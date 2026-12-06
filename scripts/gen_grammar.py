#!/usr/bin/env python3
"""Generate syntaxes/amiblitz.tmLanguage.json from an AmiBlitz3 installation.

Usage: python3 scripts/gen_grammar.py [path-to-AmiBlitz3-dir]
       (default: ~/Amiberry/HardDrives/Tools/AmiBlitz3.14)

The built-in command names come from System/TokenList.hashmap (the IDE's token table).
Language structure (comments, strings, numbers, blocks, inline assembler, ...) is defined below.
The generated grammar is committed, so packaging the extension does not need AmiBlitz.
"""
import json
import os
import re
import struct
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, "syntaxes", "amiblitz.tmLanguage.json")

# --- word lists (case-insensitive) -------------------------------------------------------------
CONTROL = """If Then Else ElseIf EndIf End While Wend Repeat Until Forever For To Step Next Select Case
Default Goto Gosub Return Pop""".split()
DECLARE = "Statement Function Macro NEWTYPE DEFTYPE Dim List SHARED FAST MaxLen Data".split()
DIRECTIVES = """CNIF CSIF CELSE CEND CERR OPTIMIZE SYNTAX USEPATH USEPATH2 USELASTPATH INCLUDE XINCLUDE
INCDIR IncBin RunErrsOn RunErrsOff LastRunErrsMode""".split()
OPERATORS = "AND OR NOT XOR MOD LSL LSR ASL ASR".split()
CONSTANTS = "True False On Off Pi".split()
ASM_DATA = "Dc Ds Dcb Even Cnop".split()

# 68000-68060 / FPU mnemonics (without size suffix)
ASM_MNEMONICS = """ABCD ADD ADDA ADDI ADDQ ADDX AND ANDI ASL ASR BCHG BCLR BSET BTST BRA BSR BCC BCS BEQ BGE
BGT BHI BLE BLS BLT BMI BNE BPL BVC BVS BHS BLO CHK CLR CMP CMPA CMPI CMPM CMP2 DBCC DBCS DBEQ DBF DBGE
DBGT DBHI DBLE DBLS DBLT DBMI DBNE DBPL DBRA DBT DBVC DBVS DIVS DIVU DIVSL DIVUL EOR EORI EXG EXT EXTB
ILLEGAL JMP JSR LEA LINK LSL LSR MOVE MOVEA MOVEC MOVEM MOVEP MOVEQ MULS MULU NBCD NEG NEGX NOP NOT
OR ORI PEA RESET ROL ROR ROXL ROXR RTD RTE RTR RTS SBCD SCC SCS SEQ SF SGE SGT SHI SLE SLS SLT SMI SNE
SPL ST SVC SVS STOP SUB SUBA SUBI SUBQ SUBX SWAP TAS TRAP TRAPV TST UNLK BFCHG BFCLR BFEXTS BFEXTU
BFFFO BFINS BFSET BFTST CAS CAS2 PACK UNPK FABS FADD FCMP FDIV FMOVE FMOVEM FMUL FNEG FSQRT FSUB FTST
FINT FINTRZ FSIN FCOS FTAN FATAN FETOX FLOGN FBEQ FBNE FBGT FBGE FBLT FBLE""".split()


def load_tokens(ab3dir):
    """Read token names from System/TokenList.hashmap.

    Entry layout: [code:4][link:4][length:4][name\\0]; real tokens have code 0x0002xxxx."""
    data = open(os.path.join(ab3dir, "System", "TokenList.hashmap"), "rb").read()
    names = set()
    for m in re.finditer(rb"[A-Za-z_][\x21-\x7e]*?\x00", data):
        s, name = m.start(), m.group()[:-1]
        if s >= 12 and struct.unpack(">I", data[s - 4:s])[0] == len(name) \
                and struct.unpack(">I", data[s - 12:s - 8])[0] >> 16 == 2:
            names.add(name.decode("latin-1"))
    return names


def trie_regex(words):
    """Compact regex matching exactly the given (lower-cased) words, longest match first."""
    trie = {}
    for w in words:
        node = trie
        for ch in w:
            node = node.setdefault(ch, {})
        node[""] = {}

    def emit(node):
        end = "" in node
        alts = [re.escape(ch) + emit(sub) for ch, sub in sorted(node.items()) if ch != ""]
        if not alts:
            return ""
        body = alts[0] if len(alts) == 1 else "(?:" + "|".join(alts) + ")"
        # word may end here or continue: optional, greedy -> longest match wins
        return "(?:" + body + ")?" if end else body

    return emit(trie)


def words_re(words):
    return "(?i:" + "|".join(sorted({w for w in words}, key=lambda w: (-len(w), w.lower()))) + ")"


# A word may not be glued to identifier characters, type suffixes, field access, constants, macros
BEFORE = r"(?<![\w$.\\#!*@'`&])"
AFTER = r"(?![\w$])"


def build(ab3dir):
    tokens = load_tokens(ab3dir)
    reserved = {w.lower() for w in CONTROL + DECLARE + DIRECTIVES + OPERATORS + CONSTANTS + ASM_DATA}
    os_calls = sorted(t for t in tokens if t.endswith("_"))
    builtins = sorted(t for t in tokens
                      if not t.endswith("_")
                      and t.lower() not in reserved
                      and t.upper() not in ASM_MNEMONICS
                      and t != t.lower())          # all-lowercase entries are PowerPC mnemonics
    print(f"{len(tokens)} tokens: {len(builtins)} commands, {len(os_calls)} OS calls", file=sys.stderr)

    builtin_re = BEFORE + "(?i:" + trie_regex({t.lower() for t in builtins}) + ")" + AFTER
    os_re = BEFORE + "(?i:" + trie_regex({t.lower()[:-1] for t in os_calls}) + ")_" + AFTER
    mnem = "|".join(sorted(ASM_MNEMONICS, key=len, reverse=True))
    asm_start = (r"^\s*(?:[.']?[A-Za-z_]\w*:\s*)?"
                 r"((?:" + mnem + r")(?:\.[BWLSDXPbwlsdxp])?|(?i:" + mnem + r")\.[BWLSDXPbwlsdxp]"
                 r"|(?i:" + "|".join(ASM_DATA) + r")(?:\.[BWLbwl])?)(?=\s|;|$)")

    g = {
        "$schema": "https://raw.githubusercontent.com/martinring/tmlanguage/master/tmlanguage.json",
        "name": "AmiBlitz",
        "scopeName": "source.amiblitz",
        "comment": "Generated by scripts/gen_grammar.py - do not edit by hand.",
        "patterns": [
            {"include": "#xtra-header"},
            {"include": "#asm-line"},
            {"include": "#comment"},
            {"include": "#string"},
            {"include": "#definitions"},
            {"include": "#label-definition"},
            {"include": "#numbers"},
            {"include": "#constants"},
            {"include": "#macro-reference"},
            {"include": "#keywords"},
            {"include": "#registers-statement"},
            {"include": "#function-call"},
            {"include": "#os-call"},
            {"include": "#builtin"},
            {"include": "#type-suffix"},
            {"include": "#variables"},
            {"include": "#operators"},
        ],
        "repository": {
            "xtra-header": {
                "comment": "Embedded compiler settings at the top of AmiBlitz3 sources",
                "begin": r"^\s*;\s*XTRA\b.*$",
                "end": r"^\s*;\s*/XTRA\b.*$",
                "name": "comment.block.documentation.xtra.amiblitz",
                "patterns": [{
                    "match": r"^(\s*;\s*)([A-Za-z][\w -]*?)(\s*=\s*)(.*)$",
                    "captures": {"2": {"name": "variable.other.property.xtra.amiblitz"},
                                 "4": {"name": "string.unquoted.xtra.amiblitz"}}}],
            },
            "comment": {"match": r";.*$", "name": "comment.line.semicolon.amiblitz"},
            "string": {
                "begin": '"', "end": '"|$',
                "beginCaptures": {"0": {"name": "punctuation.definition.string.begin.amiblitz"}},
                "endCaptures": {"0": {"name": "punctuation.definition.string.end.amiblitz"}},
                "name": "string.quoted.double.amiblitz",
                "patterns": [{
                    "comment": r"\\R<count><char> repeat, \\<hex> character, \\n etc., \\\\ backslash",
                    "match": r"\\\\(?:R[0-9A-Fa-f]{2}(?:[0-9A-Fa-f]{2}|.)|[0-9A-Fa-f]{2}|\\\\|[A-Za-z])",
                    "name": "constant.character.escape.amiblitz"}],
            },
            "definitions": {"patterns": [
                {"comment": "Function.t [FAST] name{ / Statement [FAST] name{",
                 "match": r"(?i)^\s*(Function|Statement)(\s*\.\s*[A-Za-z_]\w*)?\s+(?:(FAST)\s+)?([A-Za-z_]\w*)(?=\s*\{)",
                 "captures": {"1": {"name": "storage.type.function.amiblitz"},
                              "2": {"name": "storage.type.amiblitz"},
                              "3": {"name": "storage.modifier.amiblitz"},
                              "4": {"name": "entity.name.function.amiblitz"}}},
                {"match": r"(?i)\b(Function|Statement)\s+(Return)\b",
                 "captures": {"1": {"name": "keyword.control.amiblitz"}, "2": {"name": "keyword.control.amiblitz"}}},
                {"match": r"(?i)\b(Macro)\s+([A-Za-z_]\w*)",
                 "captures": {"1": {"name": "storage.type.macro.amiblitz"},
                              "2": {"name": "entity.name.function.preprocessor.amiblitz"}}},
                {"match": r"(?i)\b(NEWTYPE)\s*(?:(\.)\s*)?([A-Za-z_]\w*)",
                 "captures": {"1": {"name": "storage.type.struct.amiblitz"},
                              "3": {"name": "entity.name.type.amiblitz"}}},
                {"match": r"(?i)\b(End)\s+(If|Select|Statement|Function|Macro|NEWTYPE|Object)\b",
                 "captures": {"1": {"name": "keyword.control.amiblitz"}, "2": {"name": "keyword.control.amiblitz"}}},
                {"match": r"(?i)\b(Goto|Gosub)\s+([.']?[A-Za-z_]\w*)",
                 "captures": {"1": {"name": "keyword.control.amiblitz"},
                              "2": {"name": "entity.name.label.amiblitz"}}},
            ]},
            "label-definition": {"patterns": [
                {"match": r"(?i)^\s*(?!(?:else|endif|wend|next|repeat|forever|default|end|return|pop|then)\b)"
                          r"([.']?[A-Za-z_]\w*)(:)(?!=)",
                 "captures": {"1": {"name": "entity.name.label.amiblitz"},
                              "2": {"name": "punctuation.separator.label.amiblitz"}}},
                {"match": r"^\s*([.'][A-Za-z_]\w*)\b",
                 "captures": {"1": {"name": "entity.name.label.amiblitz"}}},
            ]},
            "numbers": {"patterns": [
                {"match": r"(?<![\w$])\$[0-9A-Fa-f]+\b", "name": "constant.numeric.hex.amiblitz"},
                {"match": r"(?<![\w$)\]])%[01]+\b", "name": "constant.numeric.binary.amiblitz"},
                {"match": r"@\"[^\"]*\"", "name": "constant.numeric.character.amiblitz"},
                {"match": r"(?<![\w$])(?:\d+(?:\.\d+)?|\.\d+)(?:[eE][-+]?\d+)?\b", "name": "constant.numeric.decimal.amiblitz"},
            ]},
            "constants": {"patterns": [
                {"match": r"@?#[A-Za-z_]\w*", "name": "constant.other.amiblitz"},
                {"match": BEFORE + words_re(CONSTANTS) + AFTER, "name": "constant.language.amiblitz"},
            ]},
            "macro-reference": {"patterns": [
                {"match": r"![A-Za-z_]\w*", "name": "entity.name.function.preprocessor.amiblitz"},
                {"match": r"`\d+", "name": "variable.parameter.macro.amiblitz"},
            ]},
            "keywords": {"patterns": [
                {"match": BEFORE + words_re(DIRECTIVES) + AFTER, "name": "keyword.control.directive.amiblitz"},
                {"match": BEFORE + words_re(CONTROL) + AFTER, "name": "keyword.control.amiblitz"},
                {"match": BEFORE + words_re(DECLARE) + AFTER, "name": "storage.type.amiblitz"},
                {"match": BEFORE + words_re(OPERATORS) + AFTER, "name": "keyword.operator.word.amiblitz"},
            ]},
            "registers-statement": {
                "comment": "GetReg/PutReg take a 68k register as first argument",
                "match": r"(?i)\b(GetReg|PutReg)\s+([da][0-7]|fp[0-7]?|sp)\b",
                "captures": {"1": {"name": "support.function.amiblitz"},
                             "2": {"name": "variable.language.register.amiblitz"}}},
            "function-call": {
                "comment": "User/include functions are called with braces: name{...}",
                "match": r"(?<![\w$.\\#!*@&])([A-Za-z_]\w*)(?=\s*\{)",
                "name": "entity.name.function.amiblitz"},
            "os-call": {"match": os_re, "name": "support.function.os.amiblitz"},
            "builtin": {"match": builtin_re, "name": "support.function.amiblitz"},
            "type-suffix": {"patterns": [
                {"match": r"(?<=[\w$\])])\.(?i:[bwlqfds])\b", "name": "storage.type.primitive.amiblitz"},
                {"match": r"(?<=[\w$\])])\.([A-Za-z_]\w*)", "captures": {"1": {"name": "entity.name.type.amiblitz"}}},
            ]},
            "variables": {"patterns": [
                {"match": r"\\[A-Za-z_]\w*", "name": "variable.other.member.amiblitz"},
                {"match": r"(?<![\w)\]$])\*[A-Za-z_]\w*", "name": "variable.other.pointer.amiblitz"},
            ]},
            "operators": {"match": r"<>|<=|>=|[-+*/^=<>&|~]", "name": "keyword.operator.amiblitz"},
            "asm-line": {
                "comment": "Inline 68k assembler: one instruction per line",
                "begin": asm_start,
                "beginCaptures": {"1": {"name": "keyword.other.mnemonic.amiblitz"}},
                "end": r"$",
                "name": "meta.asm.amiblitz",
                "patterns": [
                    {"include": "#comment"},
                    {"include": "#string"},
                    {"match": r"#-?(?:\$[0-9A-Fa-f]+|%[01]+|\d+)", "name": "constant.numeric.immediate.amiblitz"},
                    {"include": "#constants"},
                    {"include": "#macro-reference"},
                    {"match": r"(?i)(?<![\w$])(?:[da][0-7]|fp[0-7]|sp|pc|sr|ccr|usp)(?:\.[wl])?\b",
                     "name": "variable.language.register.amiblitz"},
                    {"include": "#numbers"},
                ],
            },
        },
    }
    return g


def main():
    ab3dir = sys.argv[1] if len(sys.argv) > 1 else os.path.expanduser("~/Amiberry/HardDrives/Tools/AmiBlitz3.14")
    g = build(ab3dir)
    os.makedirs(os.path.dirname(OUT), exist_ok=True)
    with open(OUT, "w", encoding="utf-8") as f:
        json.dump(g, f, indent=1)
        f.write("\n")
    print(OUT, f"{os.path.getsize(OUT)} bytes", file=sys.stderr)


if __name__ == "__main__":
    main()
