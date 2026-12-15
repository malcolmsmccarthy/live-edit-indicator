#!/usr/bin/env python3
"""A phone page for approving Claude's changes: the Live edit indicator's menu, as a web page.

Why it exists
    The operator approves, discards or comments on Claude's changes from the indicator's
    right-click menu in VS Code. On 2026-10-26 14:55 CDT (19:55 UTC) he asked for the same decisions
    from his phone ("open a link or something and just see a list of all the changes and approve
    like that"). This page lists every project with changes waiting for his OK, shows each change
    as a diff,
    and offers the same three decisions. It makes the same git commits the menu makes, with the
    same words in the messages, so decision_watch.py and the chat learn of a decision the same
    way whichever one he used.

How to use it (the operator; Claude never approves)
    It runs on the workstation as a service and listens only on 127.0.0.1:8820. Tailscale Serve
    publishes it to the tailnet as https://<machine>.<tailnet>.ts.net:8820, so the phone opens
    that address with Tailscale on. There is no sign-in: Tailscale names the person behind each
    request (the Tailscale-User-Login header its proxy adds), and the page serves only the login
    it was started for. Anything else, including a request that did not come through the proxy,
    is refused.

    To run it by hand for a test:
        APPROVE_PAGE_ROOT=/some/folder APPROVE_PAGE_LOGIN=me@example.com approve_page.py 8821

How it works
    1. Projects: every git project under the root (the same walk as decision_watch.py, which
       skips the ClaudeLogs archive where Claude never runs git).
    2. Waiting files: what `git diff --cached` lists, minus files that also have an unstaged
       change, because the indicator shows those as still in progress (extension.js section 7).
    3. Who wrote a change: the indicator's rule (extension.js whoWrote). Claude's typing helper
       records every write in the ledger (.claude-writes.jsonl); if the newest record for the
       file is younger than the file's last commit and its checksum matches the file, Claude
       wrote it; if the checksum differs, both did; with no record, the operator did.
    4. Approve: one commit per author with the operator as committer, as the indicator does, so
       the history reads the same whichever was used. Discard: `git stash push` with the same
       words as the menu, so the change can be brought back. Ask Claude: one JSON line appended
       to the note inbox, the indicator's format.
    5. Every change of state is a POST with a token the page issued, from a same-origin form, after
       a confirmation page; a GET never changes anything.

What it never does
    Run git in any project it did not list, push, amend, rebase, or touch anything outside git's
    index, stash and the note inbox. It does not use the tool's own identity for a commit: the
    committer is always the operator, from the workspace settings.

Settings it reads
    APPROVE_PAGE_ROOT       the folder holding the projects (default /srv/work)
    APPROVE_PAGE_LOGIN      the only Tailscale login served (default: this machine's own login,
                            read once from `tailscale status --json`)
    APPROVE_PAGE_WORKSPACE  the .code-workspace file with liveEdit.approverName and
                            liveEdit.approverEmail (default work.code-workspace in the root)
    The port is the first argument (default 8820).

Change log (newest last)
    2026-10-26 14:55 CDT (19:55 UTC)  First version, written by the Home Network session
        (operator: "go").
    2026-10-26 15:06 CDT (20:06 UTC)  own_login read the wrong key of tailscale status --json; the
        service failed to start.
    2026-10-26 16:16 CDT (21:16 UTC)  Glass restyle of the page (the operator's ask above).
"""
import hashlib
import html
import json
import os
import secrets
import subprocess
import sys
import time
import re
from datetime import datetime
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlparse
from zoneinfo import ZoneInfo

ROOT = os.path.abspath(os.environ.get('APPROVE_PAGE_ROOT', '/srv/work'))
WORKSPACE = os.environ.get('APPROVE_PAGE_WORKSPACE', os.path.join(ROOT, 'work.code-workspace'))
LEDGER = os.path.join(ROOT, '.claude-writes.jsonl')
INBOX = os.path.join(ROOT, '.claude-review-inbox.jsonl')
DEFAULT_PORT = 8820

# The words the indicator puts in its messages; decision_watch.py looks for them (its lines 59-60).
APPROVE_WORDS = 'Approved in VS Code'
DISCARD_WORDS = 'Discarded in VS Code'
# How this page marks its own decisions in the same messages, after those words.
FROM_PHONE = ' (from the phone)'
# The author named on commits of files Claude wrote (extension.js CLAUDE_AUTHOR).
CLAUDE_AUTHOR = 'Claude (Home Network session) <>'
# Files named in a commit message before "and N more" (extension.js NAMES_SHOWN).
NAMES_SHOWN = 3

# Project discovery, as decision_watch.py does it.
SKIP_FOLDERS = {'ClaudeLogs', 'node_modules', '.git'}
SEARCH_DEPTH = 4

GIT_TIMEOUT_S = 20
LOCAL_ZONE = ZoneInfo('America/Chicago')

# ---- 1. Git and the indicator's rules ------------------------------------------------------------


def git(root, *args, check=True):
    """Run git in a project and return what it printed. Fails with git's message when check."""
    result = subprocess.run(['git', '-C', root, *args], capture_output=True, text=True,
                            timeout=GIT_TIMEOUT_S)
    if check and result.returncode:
        raise RuntimeError(result.stderr.strip() or 'git failed')
    return result.stdout


def find_projects():
    """Return the git projects under ROOT, sorted by name (decision_watch.py's walk)."""
    projects = []
    for folder, subfolders, _ in os.walk(ROOT):
        if '.git' in subfolders:
            projects.append(folder)
        depth = 0 if folder == ROOT else os.path.relpath(folder, ROOT).count(os.sep) + 1
        if depth >= SEARCH_DEPTH:
            subfolders[:] = []
        else:
            subfolders[:] = [name for name in subfolders if name not in SKIP_FOLDERS]
    return sorted(projects, key=lambda p: os.path.basename(p).lower())


def waiting_files(root):
    """Return [(relative path, status letter)] staged with nothing unstaged on top (rule 2)."""
    unstaged = set(git(root, 'diff', '--name-only').split('\n'))
    unstaged |= set(git(root, 'ls-files', '--others', '--exclude-standard').split('\n'))
    files = []
    for line in git(root, 'diff', '--cached', '--name-status').split('\n'):
        if not line.strip():
            continue
        parts = line.split('\t')
        status, path = parts[0][0], parts[-1]
        if path not in unstaged:
            files.append((path, status))
    return files


def read_ledger():
    """Return the newest ledger record per file (extension.js io.readLedger)."""
    newest = {}
    try:
        with open(LEDGER, encoding='utf-8') as handle:
            for line in handle:
                try:
                    entry = json.loads(line)
                except ValueError:
                    continue
                if entry.get('file'):
                    newest[entry['file']] = entry
    except OSError:
        pass
    return newest


def who_wrote(root, relative_path, ledger):
    """Return 'claude', 'both' or 'you' for a waiting file (rule 3, extension.js whoWrote)."""
    file_path = os.path.join(root, relative_path)
    entry = ledger.get(os.path.realpath(file_path))
    if not entry:
        return 'you'
    try:
        last_commit_at = int(git(root, 'log', '-1', '--format=%ct', '--', relative_path) or 0)
    except (RuntimeError, ValueError):
        last_commit_at = 0
    if not entry.get('at', 0) > last_commit_at:
        return 'you'
    try:
        with open(file_path, 'rb') as handle:
            if hashlib.md5(handle.read()).hexdigest() == entry.get('md5'):
                return 'claude'
    except OSError:
        pass
    return 'both'


def describe_files(relative_paths):
    """Name files for a commit message, as the indicator does (extension.js describeFiles)."""
    if len(relative_paths) <= NAMES_SHOWN:
        return ', '.join(relative_paths)
    return '%s and %d more' % (', '.join(relative_paths[:NAMES_SHOWN]),
                                len(relative_paths) - NAMES_SHOWN)


def approver_identity():
    """Return git's -c options naming the operator as committer, from the workspace settings."""
    text = re.sub(r'^\s*//.*$', '', open(WORKSPACE, encoding='utf-8').read(), flags=re.M)
    settings = json.loads(text).get('settings', {})
    name = str(settings.get('liveEdit.approverName', '')).strip()
    email = str(settings.get('liveEdit.approverEmail', '')).strip()
    if not name or not email:
        raise RuntimeError('liveEdit.approverName and liveEdit.approverEmail are not both set in '
                           + WORKSPACE)
    return ['-c', 'user.name=' + name, '-c', 'user.email=' + email]


def approve(root, relative_paths):
    """Commit waiting files, one commit per author (rule 4). Returns the commits made."""
    committer = approver_identity()
    ledger = read_ledger()
    by_author = {'claude': [], 'both': [], 'you': []}
    for path in relative_paths:
        by_author[who_wrote(root, path, ledger)].append(path)
    made = []
    for author, files in by_author.items():
        if not files:
            continue
        message = APPROVE_WORDS + FROM_PHONE + ': ' + describe_files(files)
        if author == 'both':
            message += '\n\nCo-authored-by: ' + CLAUDE_AUTHOR
        author_option = ['--author=' + CLAUDE_AUTHOR] if author == 'claude' else []
        git(root, *committer, 'commit', '-q', *author_option, '-m', message, '--', *files)
        made.append((author, files, git(root, 'rev-parse', '--short', 'HEAD').strip()))
    return made


def discard(root, relative_paths):
    """Put waiting files back to their last approved version, keeping them in the stash."""
    if subprocess.run(['git', '-C', root, 'rev-parse', '--verify', '-q', 'HEAD'],
                      capture_output=True).returncode:
        raise RuntimeError('this project has no approved version yet, so there is nothing to go '
                           'back to; approve it, or ask Claude to change it')
    message = DISCARD_WORDS + FROM_PHONE + ': ' + describe_files(relative_paths)
    git(root, *approver_identity(), 'stash', 'push', '-q', '--include-untracked', '-m', message,
        '--', *relative_paths)


def leave_note(root, relative_paths, note):
    """Append the operator's note to the inbox in the indicator's format."""
    entry = {'at': datetime.now().astimezone().isoformat(timespec='milliseconds'),
             'files': [os.path.join(root, p) for p in relative_paths], 'note': note.strip(),
             'from': 'phone'}
    with open(INBOX, 'a', encoding='utf-8') as handle:
        handle.write(json.dumps(entry) + '\n')


# ---- 2. The pages --------------------------------------------------------------------------------

STYLE = """
<meta name=viewport content="width=device-width, initial-scale=1">
<style>
 /* Glass over a deep background, the recipe his other apps share:
 translucent panels with a blur behind them, a thin light border, an inner top highlight and a soft
 shadow so they float (restyled 2026-10-26 16:16 CDT (21:16 UTC); the operator: "add some clean
 looking liquid glass on there, make them float and make it look modern and clean"). */
 body { color:#e8e6e1; font: 16px/1.45 -apple-system, system-ui, sans-serif; margin:0; padding:14px;
        min-height:100vh; background:#0b0f16 fixed; background-image:
          radial-gradient(60vw 40vh at 15% 0%, rgba(70,110,200,.28), transparent 70%),
          radial-gradient(50vw 40vh at 90% 20%, rgba(120,70,170,.22), transparent 70%),
          radial-gradient(60vw 50vh at 50% 100%, rgba(40,140,120,.18), transparent 70%); }
 a { color:#9ad1ff; text-decoration:none }
 h1 { font-weight:600; font-size:24px; margin:.2em 0 .7em }
 h2 { font-weight:600; font-size:18px; margin:0 0 .5em }
 .card, pre, textarea, button { backdrop-filter: blur(14px) saturate(140%);
        -webkit-backdrop-filter: blur(14px) saturate(140%); }
 .card { background:rgba(255,255,255,.07); border:1px solid rgba(255,255,255,.16);
        border-radius:16px; padding:14px 16px; margin:0 0 14px;
        box-shadow: 0 10px 30px rgba(0,0,0,.35), inset 0 1px 0 rgba(255,255,255,.18); }
 .muted { color:#a7a9b3; font-size:14px } .st { font-family: ui-monospace, monospace }
 button { font: 500 15px/1 -apple-system, system-ui, sans-serif; color:#f2f3f7; padding:10px 16px;
        border-radius:12px; margin:6px 8px 4px 0; cursor:pointer; background:rgba(255,255,255,.08);
        border:1px solid rgba(255,255,255,.2); box-shadow: 0 6px 18px rgba(0,0,0,.3),
        inset 0 1px 0 rgba(255,255,255,.22); text-shadow: 0 1px 2px rgba(0,0,0,.4); }
 button:active { transform: translateY(1px); box-shadow: 0 3px 10px rgba(0,0,0,.3); }
 button.ok { background: linear-gradient(180deg, rgba(60,200,120,.28), rgba(60,200,120,.12));
        border-color: rgba(110,230,160,.45); }
 button.no { background: linear-gradient(180deg, rgba(230,90,70,.28), rgba(230,90,70,.12));
        border-color: rgba(255,130,110,.45); }
 button.note { background: linear-gradient(180deg, rgba(255,255,255,.14), rgba(255,255,255,.06)); }
 textarea { width:100%; min-height:90px; font-size:16px; border-radius:12px; padding:10px;
        background:rgba(0,0,0,.25); color:#eee; border:1px solid rgba(255,255,255,.18);
        box-sizing:border-box; }
 pre { background:rgba(0,0,0,.28); border:1px solid rgba(255,255,255,.08); border-radius:12px;
        padding:10px 12px; overflow-x:auto; font-size:13px; line-height:1.35; white-space: pre-wrap;
        word-break: break-all; }
 .add { color:#8fd18f } .del { color:#f29f8f } .hunk { color:#9ad1ff } .meta { color:#8a8d99 }
 .who { font-size:12px; padding:2px 9px; border-radius:10px; background:rgba(255,255,255,.1);
        border:1px solid rgba(255,255,255,.14); margin-left:6px; vertical-align:middle }
</style>"""

AUTHOR_LABEL = {'claude': 'Claude wrote it', 'both': 'Claude and you', 'you': 'you wrote it'}
STATUS_LABEL = {'A': 'new', 'M': 'changed', 'D': 'deleted', 'R': 'renamed', 'C': 'copied',
                'T': 'type changed'}


def page(title, body):
    return ('<!doctype html><html lang=en><meta charset=utf-8><title>%s</title>%s<body>%s'
            '</body></html>' % (html.escape(title), STYLE, body))


def esc(text):
    return html.escape(text, quote=True)


def diff_html(root, relative_path):
    """Return a staged diff coloured by line, escaped."""
    out = []
    for line in git(root, 'diff', '--cached', '--', relative_path).split('\n'):
        cls = ('add' if line.startswith('+') and not line.startswith('+++') else
               'del' if line.startswith('-') and not line.startswith('---') else
               'hunk' if line.startswith('@@') else
               'meta' if line[:1] in ('d', 'i', 'n', '+', '-') else '')
        out.append('<span class=%s>%s</span>' % (cls, esc(line)) if cls else esc(line))
    return '<pre>' + '\n'.join(out) + '</pre>'


def home_page():
    """Every project with waiting files, and the count; the page the phone bookmarks."""
    ledger = read_ledger()
    cards, waiting = [], 0
    for root in find_projects():
        try:
            files = waiting_files(root)
        except (RuntimeError, subprocess.TimeoutExpired) as error:
            cards.append('<div class=card><b>%s</b><div class=muted>git failed: %s</div></div>'
                         % (esc(os.path.basename(root)), esc(str(error))))
            continue
        if not files:
            continue
        waiting += len(files)
        rows = ''.join('<div>%s <span class=muted>%s</span><span class=who>%s</span></div>' % (
            esc(path), STATUS_LABEL.get(status, status),
            AUTHOR_LABEL[who_wrote(root, path, ledger)]) for path, status in files)
        cards.append('<div class=card><h2><a href="/project?root=%s">%s</a> '
                     '<span class=muted>%d waiting</span></h2>%s</div>'
                     % (esc(root), esc(os.path.basename(root)), len(files), rows))
    if not cards:
        cards.append('<div class=card>Nothing is waiting for your OK.</div>')
    head = ('<h1>Waiting for your OK <span class=muted>%d file%s</span></h1>'
            % (waiting, '' if waiting == 1 else 's'))
    return page('Approve changes', head + ''.join(cards)
                + '<p class=muted>%s</p>' % datetime.now(LOCAL_ZONE).strftime('%H:%M %Z'))


def project_page(root, token):
    """One project: each waiting file with its diff and its own buttons, and buttons for all."""
    files = waiting_files(root)
    ledger = read_ledger()
    name = esc(os.path.basename(root))
    if not files:
        return page(name, '<p><a href="/">&larr; back</a></p><div class=card>Nothing is waiting '
                    'in %s.</div>' % name)
    parts = ['<p><a href="/">&larr; all projects</a></p><h1>%s</h1>' % name]
    all_paths = [p for p, _ in files]
    parts.append(buttons(root, all_paths, token, 'ALL %d files' % len(files)))
    for path, status in files:
        parts.append('<div class=card><h2>%s <span class=muted>%s</span><span class=who>%s</span>'
                     '</h2>%s%s</div>' % (esc(path), STATUS_LABEL.get(status, status),
                                           AUTHOR_LABEL[who_wrote(root, path, ledger)],
                                           diff_html(root, path), buttons(root, [path], token)))
    return page(name, ''.join(parts))


def buttons(root, paths, token, label=None):
    """The three decisions for some files, each a form that leads to a confirmation page."""
    label = label or os.path.basename(paths[0])
    hidden = ('<input type=hidden name=root value="%s"><input type=hidden name=token value="%s">'
              % (esc(root), esc(token))) + ''.join(
        '<input type=hidden name=file value="%s">' % esc(p) for p in paths)
    return ('<form method=post action="/confirm">%s'
            '<button class=ok name=action value=approve>&#10003; Approve %s</button>'
            '<button class=no name=action value=discard>&#8617; Discard</button>'
            '<button class=note name=action value=note>&#128221; Ask Claude</button></form>'
            % (hidden, esc(label)))


def confirm_page(root, paths, action, token):
    """The question the menu asks before a decision, with the note box when asking Claude."""
    label = paths[0] if len(paths) == 1 else '%d files' % len(paths)
    hidden = ('<input type=hidden name=root value="%s"><input type=hidden name=token value="%s">'
              '<input type=hidden name=action value="%s">' % (esc(root), esc(token), esc(action))
              ) + ''.join('<input type=hidden name=file value="%s">' % esc(p) for p in paths)
    back = '<p><a href="/project?root=%s">&larr; back</a></p>' % esc(root)
    if action == 'approve':
        text = ('<h1>Approve ALL changes in %s?</h1><p>This approves every change in %s, whether '
                'or not you have read each line.</p>' % (esc(label), 'it' if len(paths) == 1 else
                                                          esc(describe_files(paths))))
        button = '<button class=ok>Approve</button>'
    elif action == 'discard':
        text = ("<h1>Discard Claude's change to %s?</h1><p>It goes back to its last approved "
                "version. The discarded version is kept in git's stash, so Claude can bring it "
                'back.</p>' % esc(label))
        button = '<button class=no>Discard</button>'
    else:
        text = ('<h1>Ask Claude to change %s</h1><p class=muted>Claude reads this with your next '
                'chat message.</p><textarea name=note placeholder="What should change?" '
                'required></textarea>' % esc(label))
        button = '<button class=note>Send the note</button>'
    return page('Confirm', back + '<form method=post action="/do">%s%s%s</form>'
                % (hidden, text, button))


def done_page(root, text):
    return page('Done', '<div class=card>%s</div><p><a href="/">&larr; all projects</a> &nbsp; '
                '<a href="/project?root=%s">this project</a></p>' % (text, esc(root)))


# ---- 3. The server -------------------------------------------------------------------------------


def own_login():
    """Return this machine's Tailscale login, for the default of APPROVE_PAGE_LOGIN."""
    status = json.loads(subprocess.run(['tailscale', 'status', '--json'], capture_output=True,
                                       text=True, timeout=10).stdout)
    # the node's user is under User, keyed by Self.UserID (Tailscale 1.90, 2026-10-26)
    return status['User'][str(status['Self']['UserID'])]['LoginName']


class Handler(BaseHTTPRequestHandler):
    """One request. Refuses anyone but the operator, then serves the pages above."""

    server_version = 'approve-page'
    login = None
    token = secrets.token_urlsafe(24)
    projects = set()

    def allowed(self):
        """True when Tailscale names the operator. The proxy sets the header; a browser cannot
        set it on a request the proxy forwards, and the server listens only on loopback."""
        who = self.headers.get('Tailscale-User-Login', '')
        if who == self.login:
            return True
        self.send_error(403, 'Not for you (%s)' % (who or 'no Tailscale identity'))
        return False

    def known_root(self, root):
        """True when root is a project this page listed; anything else is refused (rule 5)."""
        if root in Handler.projects:
            return True
        self.send_error(400, 'not a listed project')
        return False

    def reply(self, body, status=200):
        data = body.encode('utf-8')
        self.send_response(status)
        self.send_header('Content-Type', 'text/html; charset=utf-8')
        self.send_header('Content-Length', str(len(data)))
        self.send_header('Cache-Control', 'no-store')
        self.send_header('Content-Security-Policy',
                         "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'")
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):
        if not self.allowed():
            return
        url = urlparse(self.path)
        query = parse_qs(url.query)
        try:
            if url.path == '/':
                Handler.projects = set(find_projects())
                self.reply(home_page())
            elif url.path == '/project' and self.known_root(query.get('root', [''])[0]):
                self.reply(project_page(query['root'][0], self.token))
            elif url.path not in ('/', '/project'):
                self.send_error(404)
        except (RuntimeError, subprocess.TimeoutExpired, OSError) as error:
            self.reply(page('Error', '<div class=card>%s</div>' % esc(str(error))), 500)

    def do_POST(self):
        if not self.allowed():
            return
        if self.headers.get('Sec-Fetch-Site', 'same-origin') not in ('same-origin', 'none'):
            return self.send_error(403, 'cross-site request')
        length = int(self.headers.get('Content-Length', '0'))
        form = parse_qs(self.rfile.read(min(length, 200000)).decode('utf-8'))
        root, action = form.get('root', [''])[0], form.get('action', [''])[0]
        paths = [p for p in form.get('file', []) if p and '..' not in p.split('/')]
        if form.get('token', [''])[0] != self.token:
            return self.send_error(403, 'stale page: open it again')
        if not paths or action not in ('approve', 'discard', 'note'):
            return self.send_error(400, 'bad request')
        if not self.known_root(root):
            return
        try:
            if self.path == '/confirm':
                return self.reply(confirm_page(root, paths, action, self.token))
            if self.path != '/do':
                return self.send_error(404)
            # only files still waiting can be acted on: the page may be minutes old
            waiting = {p for p, _ in waiting_files(root)}
            paths = [p for p in paths if p in waiting]
            if not paths:
                return self.reply(done_page(root, 'Those files are no longer waiting.'))
            if action == 'approve':
                made = approve(root, paths)
                text = '&#10003; Approved: ' + '; '.join(
                    '%s (%s, %s)' % (esc(describe_files(f)), AUTHOR_LABEL[a], h)
                    for a, f, h in made)
            elif action == 'discard':
                discard(root, paths)
                text = '&#8617; Discarded (kept in the stash): ' + esc(describe_files(paths))
            else:
                note = form.get('note', [''])[0].strip()
                if not note:
                    return self.reply(confirm_page(root, paths, action, self.token))
                leave_note(root, paths, note)
                text = '&#128221; Note saved for Claude about ' + esc(describe_files(paths))
            self.log_message('%s %s %s', action, os.path.basename(root), describe_files(paths))
            self.reply(done_page(root, text))
        except (RuntimeError, subprocess.TimeoutExpired, OSError) as error:
            self.reply(page('Error', '<div class=card>Could not %s in %s: %s</div>'
                            % (action, esc(os.path.basename(root)), esc(str(error)))), 500)

    def log_message(self, fmt, *args):
        sys.stderr.write('%s %s\n' % (time.strftime('%H:%M:%S'), fmt % args))
        sys.stderr.flush()


def main():
    port = int(sys.argv[1]) if len(sys.argv) > 1 else DEFAULT_PORT
    Handler.login = os.environ.get('APPROVE_PAGE_LOGIN') or own_login()
    approver_identity()  # fail at start, not at the first approval, if the settings are missing
    server = ThreadingHTTPServer(('127.0.0.1', port), Handler)
    sys.stderr.write('approve page on 127.0.0.1:%d for %s, projects under %s\n'
                     % (port, Handler.login, ROOT))
    server.serve_forever()


if __name__ == '__main__':
    main()
