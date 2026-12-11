#!/usr/bin/env python3
"""Type a change into a file a few characters at a time, so the operator can watch it in VS Code.

Why it exists
    The operator follows Claude's edits live in VS Code. A normal write makes a whole change appear
    at once; this tool makes it appear as typing. It also records every write in a ledger, which the
    Live edit indicator reads to tell whether Claude or the operator wrote a change.

How to use it
    livetype.py FILE --replace OLD.txt NEW.txt
        Replace the one place FILE contains OLD.txt's text with NEW.txt's text. Refuses unless that
        text occurs exactly once, so an edit can never land in the wrong place.
    livetype.py FILE --new NEW.txt
        Create FILE holding NEW.txt's text. Refuses if FILE already exists.
    livetype.py FILE --record-delete
        Record that Claude deleted FILE (after it went to the Trash). Refuses if FILE still exists.
    Options: --cps N (characters per second when typing on disk, default 30), --tmp PATH,
    --ledger PATH, --queue PATH (the folder VS Code takes changes from), --no-editor (always type
    on disk).

How it works
    A --replace is first offered to VS Code (since 2026-10-14): when the Live edit indicator 0.6.0
    shows FILE in an editor, it types the change there, at the speed the operator chose, and saves
    the file; this tool then checks the saved file against the intended text and records it in the
    ledger. When no VS Code window takes the change within CLAIM_WAIT_S, it is typed on disk:
    1. The old text is removed in one step.
    2. The new text is written 3 characters at a time, with a pause after each step, three times as
       long after a line break, so lines appear one after another. Each step rewrites the whole file
       through a temporary file and a rename. A rename is atomic, so VS Code always reads a complete
       file, never a half-written one. The file keeps its permissions.
    3. At the end it checks that the file holds exactly the intended text, adds a line to the ledger
       (time, file, MD5 checksum, operation) and prints a one-line summary.

What it never does
    It writes no file other than FILE, its temporary file, the ledger and the queue folder's
    request files, and it never runs git. It deletes nothing: a request no window took is renamed
    withdrawn.json, and the next request's files replace the last one's.

Change log (newest last)
    2026-10-13  First version: --replace and --new.
    2026-10-13  Ledger and --record-delete, so the indicator can name the author of each change.
    2026-10-13  Rewritten for readability following the project's code style guide. No change in behaviour:
                old and new versions were run on the same inputs and gave the same results.
    2026-10-14  A --replace is typed into the VS Code editor that shows FILE, when there is one
                (Live edit indicator 0.6.0, the operator's ask). --queue and --no-editor.
"""
import argparse
import hashlib
import json
import os
import stat
import sys
import time
import uuid

# The temporary file sits outside every repository, so neither git nor the indicator ever sees it.
# It must be on the same file system as FILE, because an atomic rename cannot cross file systems;
# /srv/work holds all the projects (change these defaults with the flags below).
DEFAULT_TMP = '/srv/work/.livetype.tmp'
DEFAULT_LEDGER = '/srv/work/.claude-writes.jsonl'
DEFAULT_QUEUE = '/srv/work/.claude-typing'
DEFAULT_CPS = 30.0

# Typing rhythm: characters written per step, and how many times longer the pause is after a line
# break than after other characters.
CHARS_PER_STEP = 3
LINE_BREAK_PAUSE_FACTOR = 3

# Permissions of a file made with --new: the owner can write it, everyone can read it.
NEW_FILE_MODE = 0o644

# Typing in VS Code (2026-10-14). A window running the Live edit indicator checks the queue every
# 0.2 s, so one that shows FILE takes a request well within CLAIM_WAIT_S. While it types, it renews
# claimed.json's time every second, so a claim left alone for STALE_CLAIM_S means it went away.
CLAIM_WAIT_S = 1.0
STALE_CLAIM_S = 10.0
POLL_S = 0.05


def parse_arguments():
    """Read the command line. Exactly one of --replace, --new and --record-delete is required."""
    parser = argparse.ArgumentParser()
    parser.add_argument('file')
    action = parser.add_mutually_exclusive_group(required=True)
    action.add_argument('--replace', nargs=2, metavar=('OLD', 'NEW'))
    action.add_argument('--new', metavar='NEW')
    action.add_argument('--record-delete', action='store_true')
    parser.add_argument('--cps', type=float, default=DEFAULT_CPS)
    parser.add_argument('--tmp', default=DEFAULT_TMP)
    parser.add_argument('--ledger', default=DEFAULT_LEDGER)
    parser.add_argument('--queue', default=DEFAULT_QUEUE)
    parser.add_argument('--no-editor', action='store_true')
    return parser.parse_args()


def read_text(path):
    """Return a file's text, read as UTF-8.

    NOTE: Python's text mode turns Windows line endings (\\r\\n) into \\n, so a file with them is
    saved with \\n. The projects here all use \\n.
    """
    with open(path, encoding='utf-8') as handle:
        return handle.read()


def record_in_ledger(ledger_path, file_path, md5, operation):
    """Add one line to the ledger: when, which file, its checksum, and what was done.

    The file's path is stored with symbolic links resolved, so the indicator finds the entry however
    the file was reached. When the operator approves a change, the indicator compares the file with
    this checksum: if they match, Claude is the author.
    """
    entry = {'at': time.time(), 'file': os.path.realpath(file_path), 'md5': md5, 'op': operation}
    with open(ledger_path, 'a', encoding='utf-8') as ledger:
        ledger.write(json.dumps(entry) + '\n')


def plan_edit(args):
    """Work out the text before and after the change, the new text, and the file's permissions.

    Returns (prefix, suffix, new_text, mode). Stops the program with a message instead when the edit
    is refused.
    """
    if args.new:
        if os.path.exists(args.file):
            sys.exit('refusing: %s exists' % args.file)
        return '', '', read_text(args.new), NEW_FILE_MODE

    current = read_text(args.file)
    old_text = read_text(args.replace[0])
    new_text = read_text(args.replace[1])

    # The old text must occur exactly once; anything else means the edit would be ambiguous.
    occurrences = current.count(old_text)
    if occurrences != 1:
        sys.exit('refusing: the old text occurs %d times, expected 1' % occurrences)

    start = current.index(old_text)
    prefix = current[:start]
    suffix = current[start + len(old_text):]
    mode = stat.S_IMODE(os.stat(args.file).st_mode)
    return prefix, suffix, new_text, mode


def write_whole_file(args, body, mode):
    """Replace FILE's contents with `body` in one atomic step, keeping its permissions."""
    with open(args.tmp, 'w', encoding='utf-8') as tmp:
        tmp.write(body)
    os.chmod(args.tmp, mode)
    os.replace(args.tmp, args.file)


def md5_of(data):
    """Return the MD5 checksum of some bytes, in hex, as the ledger and the indicator compute it."""
    return hashlib.md5(data).hexdigest()


def read_json(path):
    """Return the JSON a file holds, or None when the file is missing or not complete JSON."""
    try:
        with open(path, encoding='utf-8') as handle:
            return json.load(handle)
    except (OSError, ValueError):
        return None


def disk_state(path, before):
    """Say whether the file at `path` still has the checksum `before`."""
    with open(path, 'rb') as handle:
        return 'unchanged' if md5_of(handle.read()) == before else 'changed by something else'


def type_in_editor(args, prefix, new_text, suffix):
    """Offer the change to VS Code, and wait while a window types it into its editor.

    Returns FILE's MD5 checksum as the window saved it, or None when no window took the change
    within CLAIM_WAIT_S; the caller then types it on disk. Stops the program with a message when a
    window took the change but did not finish it.
    """
    request_path = os.path.join(args.queue, 'request.json')
    claimed_path = os.path.join(args.queue, 'claimed.json')
    done_path = os.path.join(args.queue, 'done.json')
    withdrawn_path = os.path.join(args.queue, 'withdrawn.json')
    name = os.path.basename(args.file)
    os.makedirs(args.queue, exist_ok=True)

    # Step 1: a request left by a run that stopped early is taken back first.
    try:
        os.rename(request_path, withdrawn_path)
    except FileNotFoundError:
        pass

    # Step 2: the request, written through a temporary name so that no window reads half of it.
    with open(args.file, 'rb') as handle:
        before = md5_of(handle.read())
    request = {
        'id': uuid.uuid4().hex,
        'made': time.time() * 1000,  # in ms, as JavaScript counts time
        'file': os.path.realpath(args.file),
        'old': read_text(args.replace[0]),
        'new': new_text,
        'before': before,
        'after': md5_of((prefix + new_text + suffix).encode('utf-8')),
    }
    with open(request_path + '.tmp', 'w', encoding='utf-8') as handle:
        json.dump(request, handle)
    os.replace(request_path + '.tmp', request_path)

    # Step 3: give the windows CLAIM_WAIT_S to take it, then take it back. Taking it back fails
    # only when a window took it at the last moment.
    deadline = time.time() + CLAIM_WAIT_S
    while os.path.exists(request_path) and time.time() < deadline:
        time.sleep(POLL_S)
    try:
        os.rename(request_path, withdrawn_path)
        return None
    except FileNotFoundError:
        pass

    # Step 4: wait for the window's report, as long as it keeps renewing its claim.
    while True:
        done = read_json(done_path)
        if done and done.get('id') == request['id']:
            break
        try:
            silent_for = time.time() - os.path.getmtime(claimed_path)
        except FileNotFoundError:
            silent_for = STALE_CLAIM_S + 1  # the claim is gone, so no window is typing the change
        if silent_for > STALE_CLAIM_S:
            sys.exit('stopped: the VS Code window typing the change stopped answering; '
                     '%s on disk is %s' % (name, disk_state(args.file, before)))
        time.sleep(POLL_S)

    # Step 5: check the window's report against the file on disk.
    if done.get('result') != 'typed':
        sys.exit('stopped: VS Code stopped typing (%s); %s on disk is %s'
                 % (done.get('reason'), name, disk_state(args.file, before)))
    with open(args.file, 'rb') as handle:
        on_disk = md5_of(handle.read())
    if done.get('md5') != request['after'] or on_disk != request['after']:
        sys.exit('stopped: %s as VS Code saved it differs from the intended text' % name)
    return on_disk


def main():
    args = parse_arguments()

    # A deletion is only recorded: Claude has already moved the file to the Trash.
    if args.record_delete:
        if os.path.exists(args.file):
            sys.exit('refusing: %s still exists' % args.file)
        record_in_ledger(args.ledger, args.file, 'deleted', 'delete')
        print('%s: deletion recorded' % os.path.basename(args.file))
        sys.exit(0)

    prefix, suffix, new_text, mode = plan_edit(args)

    # First, since 2026-10-14: a change to an existing file is offered to VS Code. Only when no
    # window takes it do the steps below type it on disk.
    if args.replace and not args.no_editor:
        started = time.time()
        digest = type_in_editor(args, prefix, new_text, suffix)
        if digest:
            record_in_ledger(args.ledger, args.file, digest, 'replace')
            summary = '%s: %d chars typed in VS Code in %.0f s, md5 %s'
            print(summary % (os.path.basename(args.file), len(new_text), time.time() - started,
                             digest[:8]))
            return

    # Step 1: the old text goes in one step.
    started = time.time()
    writes = 0
    write_whole_file(args, prefix + suffix, mode)
    writes += 1

    # Step 2: type the new text, CHARS_PER_STEP characters at a time.
    pause = CHARS_PER_STEP / args.cps
    typed = 0
    while typed < len(new_text):
        typed = min(len(new_text), typed + CHARS_PER_STEP)
        write_whole_file(args, prefix + new_text[:typed] + suffix, mode)
        writes += 1
        ended_a_line = new_text[typed - 1] == '\n'
        time.sleep(pause * LINE_BREAK_PAUSE_FACTOR if ended_a_line else pause)

    # Step 3: check the result, record it in the ledger, and report.
    final = read_text(args.file)
    assert final == prefix + new_text + suffix, 'final content differs from the intended text'
    with open(args.file, 'rb') as handle:
        digest = hashlib.md5(handle.read()).hexdigest()
    record_in_ledger(args.ledger, args.file, digest, 'new' if args.new else 'replace')
    summary = '%s: %d chars typed in %.0f s, %d writes, mode %o, md5 %s'
    print(summary % (os.path.basename(args.file), len(new_text), time.time() - started, writes,
                     mode, digest[:8]))


if __name__ == '__main__':
    main()
