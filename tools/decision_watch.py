#!/usr/bin/env python3
"""Wait until the operator decides on Claude's work in VS Code, print the decision, and exit.

Why it exists
    The operator approves, discards or comments on Claude's changes from the Live edit
    indicator's right-click menu. Until now Claude learned of a decision only when he typed a
    message in the chat. On 2026-10-14 he asked for the chat to carry on by itself the moment
    he decides. Claude starts this script in the background just before it ends a turn that
    leaves something waiting for him. When the script exits, Claude Science wakes the chat and
    hands Claude what the script printed.

How to use it (Claude runs it; the operator never needs to)
    decision_watch.py [MAX_SECONDS]
        Waits at most MAX_SECONDS, four hours by default. Exit status 0: a decision was made,
        printed one line per decision. Exit status 2: no decision was made in that time.
    The environment variable DECISION_WATCH_ROOT replaces /srv/work; the tests use it.

How it works
    1. Finds every git project under the root, except the ClaudeLogs archive, and notes the
       length of three kinds of record: each project's history log (.git/logs/HEAD, one line
       per commit), its stash log (.git/logs/refs/stash, one line per Discard) and the note
       inbox (.claude-review-inbox.jsonl, one line per "Ask Claude to change this").
    2. Checks those lengths once a second. When one grows, it waits two seconds more, because
       one Approve can make up to three commits in a row, and then reads only the new lines.
    3. Keeps the lines that come from the indicator's menu: commits whose message starts
       "Approved in VS Code", stashes whose message contains "Discarded in VS Code", and every
       new note. It prints them and exits. Anything else, such as another session's commit,
       is passed over, and the wait goes on.

What it never does
    It only reads files. It runs no git command and writes nothing anywhere.

Change log (newest last)
    2026-10-14 12:05 CDT (17:05 UTC)  First version.
"""
import json
import os
import sys
import time
from datetime import datetime
from zoneinfo import ZoneInfo

ROOT = os.environ.get('DECISION_WATCH_ROOT', '/srv/work')
INBOX = os.path.join(ROOT, '.claude-review-inbox.jsonl')

# How often the records are checked, in seconds. Reading the length of a few dozen files takes
# well under a millisecond, so checking once a second costs nothing noticeable.
CHECK_EVERY_S = 1.0

# How long to wait, in seconds, after the first sign of a decision before reading it. An
# Approve on a folder makes one commit per author, up to three in a row (indicator section 13).
SETTLE_S = 2.0

# The longest wait, in seconds, when no limit is given: four hours.
DEFAULT_MAX_S = 4 * 60 * 60

# The words the Live edit indicator puts in its messages (extension.js 0.4.0, lines 1081 and
# 1147). A commit or a stash without them was not made from the menu.
APPROVE_WORDS = 'Approved in VS Code'
DISCARD_WORDS = 'Discarded in VS Code'

# Folders never searched for projects: the archive, which other sessions commit to and where
# Claude never runs git, and installed packages. Projects sit at most this many folders deep.
SKIP_FOLDERS = {'ClaudeLogs', 'node_modules', '.git'}
SEARCH_DEPTH = 4

# The operator's time zone, for the time printed with each decision.
LOCAL_ZONE = ZoneInfo('America/Chicago')

# A note is cut to this many characters in the output; the whole note stays in the inbox.
NOTE_CHARS = 300


def find_projects(root):
    """Return the folders under `root` that are git projects.

    A folder is a project when it holds a .git folder. The search skips SKIP_FOLDERS and goes
    no deeper than SEARCH_DEPTH folders below `root`.
    """
    projects = []
    for folder, subfolders, _ in os.walk(root):
        # Step 1: a folder holding .git is a project.
        if '.git' in subfolders:
            projects.append(folder)

        # Step 2: decide where the walk goes next.
        depth = 0 if folder == root else os.path.relpath(folder, root).count(os.sep) + 1
        if depth >= SEARCH_DEPTH:
            subfolders[:] = []
        else:
            subfolders[:] = [name for name in subfolders if name not in SKIP_FOLDERS]
    return projects


def watched_records(projects):
    """List the records to watch, as (kind, project, path).

    Every project has a history log and a stash log, and there is one note inbox. A record that
    does not exist yet is watched as well: it counts as empty until it is created.
    """
    records = []
    for project in projects:
        git_logs = os.path.join(project, '.git', 'logs')
        records.append(('commit', project, os.path.join(git_logs, 'HEAD')))
        records.append(('stash', project, os.path.join(git_logs, 'refs', 'stash')))
    records.append(('note', ROOT, INBOX))
    return records


def length_of(path):
    """Return the length of a file in bytes, or 0 when it does not exist yet."""
    try:
        return os.path.getsize(path)
    except OSError:
        return 0


def read_after(path, offset):
    """Return the text of a file from byte `offset` to its end."""
    with open(path, 'rb') as handle:
        handle.seek(offset)
        return handle.read().decode('utf-8', errors='replace')


def local_time(epoch_seconds):
    """Return a time as the operator reads it, for example '12:04:31 CDT'."""
    return datetime.fromtimestamp(epoch_seconds, LOCAL_ZONE).strftime('%H:%M:%S %Z')


def decisions_in(kind, project, new_text):
    """Return one printable line for each decision among the new lines of a record.

    Args:
        kind: 'commit', 'stash' or 'note', as listed by watched_records().
        project: the project the record belongs to (the root, for the note inbox).
        new_text: the lines added to the record since it was last read.
    Returns:
        A list of lines such as
        'approved   12:04:31 CDT  projects/example  Approved in VS Code: x.js'.
    """
    found = []
    where = os.path.relpath(project, ROOT)
    for line in new_text.splitlines():
        # Step 1: a note is one JSON object: when it was left, on which files, and what it says.
        if kind == 'note':
            try:
                note = json.loads(line)
            except ValueError:
                continue  # not a complete note
            files = ', '.join(os.path.relpath(f, ROOT) for f in note.get('files') or [])
            words = ' '.join(str(note.get('note', '')).split())[:NOTE_CHARS]
            found.append('note       %s  %s  %s' % (note.get('at', '?'), files, words))
            continue

        # Step 2: a history or stash line is "<old> <new> <who> <email> <time> <zone>",
        # a tab, then the message.
        head, _, message = line.partition('\t')
        parts = head.split()
        if len(parts) < 2 or not parts[-2].isdigit():
            continue
        when = local_time(int(parts[-2]))

        # Step 3: keep only what the menu made.
        if kind == 'commit' and APPROVE_WORDS in message:
            subject = message.split(': ', 1)[-1]  # drop git's "commit: " in front
            found.append('approved   %s  %s  %s' % (when, where, subject))
        elif kind == 'stash' and DISCARD_WORDS in message:
            found.append('discarded  %s  %s  %s' % (when, where, message))
    return found


def main():
    """Wait for a decision and print it (exit 0), or give up after the limit (exit 2)."""
    # Step 1: what to watch, and how long each record is now.
    max_seconds = float(sys.argv[1]) if len(sys.argv) > 1 else DEFAULT_MAX_S
    projects = find_projects(ROOT)
    records = watched_records(projects)
    lengths = {path: length_of(path) for _, _, path in records}
    started = time.time()
    noun = 'project' if len(projects) == 1 else 'projects'
    print('watching %d %s and the note inbox from %s, for at most %d s'
          % (len(projects), noun, local_time(started), max_seconds), flush=True)

    # Step 2: check once a second until a record changes length or the time is up.
    while time.time() - started < max_seconds:
        time.sleep(CHECK_EVERY_S)
        if all(length_of(path) == lengths[path] for _, _, path in records):
            continue

        # Step 3: let a burst of commits finish, then read every record that grew.
        time.sleep(SETTLE_S)
        decisions = []
        for kind, project, path in records:
            length = length_of(path)
            if length > lengths[path]:
                decisions += decisions_in(kind, project, read_after(path, lengths[path]))
            lengths[path] = length  # a record that shrank, like the inbox once read, starts over

        # Step 4: a decision ends the wait; anything else is passed over.
        if decisions:
            print('\n'.join(decisions))
            return 0

    print('no decision in %d s' % max_seconds)
    return 2


if __name__ == '__main__':
    sys.exit(main())
