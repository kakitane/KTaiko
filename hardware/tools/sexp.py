# SPDX-FileCopyrightText: 2026 kakitane
#
# SPDX-License-Identifier: Apache-2.0

"""Minimal S-expression reader/writer for KiCad files (no external deps)."""
import re

_tok = re.compile(r'\s*(?:(\()|(\))|("(?:[^"\\]|\\.)*")|([^\s()"]+))', re.S)
BS = chr(92)  # backslash


class Sym(str):
    """Unquoted atom."""


def _unescape(s):
    out = []
    i = 0
    while i < len(s):
        c = s[i]
        if c == BS and i + 1 < len(s):
            n = s[i + 1]
            out.append({'n': '\n', 't': '\t'}.get(n, n))
            i += 2
        else:
            out.append(c)
            i += 1
    return ''.join(out)


def parse(text):
    stack = [[]]
    pos = 0
    n = len(text)
    while pos < n:
        m = _tok.match(text, pos)
        if not m:
            if text[pos:].strip() == '':
                break
            raise ValueError('parse error at %d' % pos)
        pos = m.end()
        lp, rp, s, a = m.groups()
        if lp:
            stack.append([])
        elif rp:
            if len(stack) == 1:
                raise ValueError('unbalanced ) at %d' % pos)
            x = stack.pop()
            stack[-1].append(x)
        elif s is not None:
            stack[-1].append(_unescape(s[1:-1]))
        elif a is not None:
            stack[-1].append(Sym(a))
    if len(stack) != 1:
        raise ValueError('unclosed ( (%d remaining)' % (len(stack) - 1))
    return stack[0][0] if len(stack[0]) == 1 else stack[0]


def _q(s):
    s = str(s).replace(BS, BS + BS).replace('"', BS + '"').replace('\n', BS + 'n').replace('\t', BS + 't')
    return '"' + s + '"'


def dump(x, indent=0):
    if isinstance(x, list):
        if not x:
            return '()'
        if all(not isinstance(e, list) for e in x):
            return '(' + ' '.join(dump(e) for e in x) + ')'
        head = []
        rest = []
        for i, e in enumerate(x):
            if isinstance(e, list):
                rest = x[i:]
                break
            head.append(e)
        pad = '\t' * (indent + 1)
        out = '(' + ' '.join(dump(e) for e in head)
        for e in rest:
            out += '\n' + pad + dump(e, indent + 1)
        return out + '\n' + '\t' * indent + ')'
    if isinstance(x, Sym):
        return str(x)
    if isinstance(x, bool):
        return 'yes' if x else 'no'
    if isinstance(x, float):
        s = ('%.4f' % x).rstrip('0').rstrip('.')
        return '0' if s in ('-0', '') else s
    if isinstance(x, int):
        return str(x)
    return _q(x)


def find(x, key):
    return [e for e in x if isinstance(e, list) and e and e[0] == key]


def find1(x, key):
    r = find(x, key)
    return r[0] if r else None
