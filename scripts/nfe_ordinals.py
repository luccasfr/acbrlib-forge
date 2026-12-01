"""Preserva e verifica os ordinais das DLLs ConsoleMT da NFe."""

import json
from pathlib import Path
import re
import struct
import sys


NAME = r"NFE_[A-Za-z0-9_]+"
INDEX = r" \{\$IFDEF MSWINDOWS\}index (\d+)\{\$ENDIF\}"
EXPORT = re.compile(rf"({NAME})(?:{INDEX})?")
BASELINE = Path(__file__).resolve().parents[1] / "patches" / "windows-nfe-ordinals.json"
WINDOWS_PE = {"windows-i386": (0x14C, 0x10B), "windows-x86_64": (0x8664, 0x20B)}


def load_table(path=BASELINE):
    return json.loads(path.read_text(encoding="utf-8"))


def expected_exports(table, revision):
    minimum = table["baseline"]["revision"]
    entries = table["exports"]
    result = {}
    last_since = minimum
    seen = set()
    for ordinal, entry in enumerate(entries, 1):
        name, since = entry["name"], entry["since"]
        if (
            entry["ordinal"] != ordinal
            or ordinal > 65535
            or since < last_since
            or not re.fullmatch(NAME, name)
            or name.casefold() in seen
        ):
            raise ValueError(f"Entrada inválida na tabela da NFe: {entry!r}")
        last_since = since
        seen.add(name.casefold())
        if revision >= since:
            result[name] = ordinal
    return result


def compare_exports(expected, actual):
    missing = sorted(expected.keys() - actual.keys())
    extra = sorted(actual.keys() - expected.keys())
    changed = [
        f"{name}: {expected[name]} → {actual[name]}"
        for name in sorted(expected.keys() & actual.keys())
        if actual[name] != expected[name]
    ]
    if missing or extra or changed:
        raise ValueError(
            f"Exportações NFe divergentes. Ausentes: {missing}. Novas: {extra}. "
            f"Ordinais incorretos: {changed}."
        )


def pin_source(source, expected):
    blocks = list(re.finditer(r"^[ \t]*exports[ \t]*\r?$", source, re.MULTILINE | re.IGNORECASE))
    if len(blocks) != 1:
        raise ValueError("Esperado exatamente um bloco exports da NFe.")
    start = blocks[0].end()
    end = source.index(";", start)
    body = source[start:end]
    entries = re.sub(r"//[^\r\n]*", "", body).split(",")
    names = set()
    for entry in entries:
        match = EXPORT.fullmatch(entry.strip())
        if not match or match[1] in names:
            raise ValueError(f"Exportação NFe inválida ou repetida: {entry.strip()!r}")
        names.add(match[1])
        if match[2] is not None and int(match[2]) != expected.get(match[1]):
            raise ValueError(f"Ordinal explícito inesperado em {match[1]}: {match[2]}")
    compare_exports(expected, {name: expected.get(name) for name in names})

    def replace(match):
        if match[1] is None:
            return match[0]
        name = match[1]
        return f"{name} {{$IFDEF MSWINDOWS}}index {expected[name]}{{$ENDIF}}"

    pinned = re.sub(rf"//[^\r\n]*|{EXPORT.pattern}", replace, body)
    return source[:start] + pinned + source[end:]


def read_pe_exports(data, target=None):
    """Retorna os nomes e ordinais reais da tabela de exportação PE32/PE32+."""
    def unpack(fmt, offset):
        return struct.unpack_from("<" + fmt, data, offset)

    if data[:2] != b"MZ":
        raise ValueError("Assinatura DOS ausente.")
    pe, = unpack("I", 60)
    if data[pe:pe + 4] != b"PE\0\0":
        raise ValueError("Assinatura PE ausente.")
    machine, count, _, _, _, header_size, _ = unpack("HHIIIHH", pe + 4)
    optional = pe + 24
    magic, = unpack("H", optional)
    if target and (machine, magic) != WINDOWS_PE[target]:
        raise ValueError(f"Arquitetura PE incompatível com {target}.")
    directory = {0x10B: 96, 0x20B: 112}.get(magic)
    if directory is None or header_size < directory + 8 or unpack("I", optional + directory - 4)[0] < 1:
        raise ValueError("Cabeçalho opcional PE sem diretório de exportações.")
    export_rva, export_size = unpack("II", optional + directory)
    if not export_rva or export_size < 40:
        raise ValueError("Diretório de exportações PE ausente.")
    sections = [
        unpack("III", optional + header_size + index * 40 + 12)
        for index in range(count)
    ]

    def locate(rva, size):
        for address, length, offset in sections:
            relative = rva - address
            if 0 <= relative and relative + size <= length and offset + length <= len(data):
                return offset + relative, offset + length
        raise ValueError(f"Endereço inválido na tabela PE: {rva:#x}.")

    def table(fmt, rva, size):
        offset, _ = locate(rva, size)
        return unpack(fmt, offset)

    _, _, _, _, _, base, functions, names, addresses, strings, ordinals = table(
        "IIHHIIIIIII", export_rva, 40
    )
    if base != 1 or functions != names or not 1 <= names <= 65535:
        raise ValueError("A DLL NFe precisa de ordinais consecutivos a partir de 1, todos com nome.")
    functions_rva = table(f"{functions}I", addresses, 4 * functions)
    names_rva = table(f"{names}I", strings, 4 * names)
    ordinal_indices = table(f"{names}H", ordinals, 2 * names)
    if set(ordinal_indices) != set(range(functions)):
        raise ValueError("A DLL NFe contém ordinais sem nome ou com nomes duplicados.")
    for rva in functions_rva:
        if not rva or export_rva <= rva < export_rva + export_size:
            raise ValueError("A DLL NFe contém exportação vazia ou encaminhada.")

    result = {}
    for name_rva, index in zip(names_rva, ordinal_indices):
        offset, limit = locate(name_rva, 1)
        end = data.index(b"\0", offset, limit)
        name = data[offset:end].decode("ascii")
        if name in result:
            raise ValueError(f"Exportação duplicada na DLL NFe: {name}.")
        result[name] = base + index
    return result


def main():
    mode, table_path, revision, path, *targets = sys.argv[1:]
    try:
        if mode == "apply" and not targets:
            target = None
        elif mode == "verify" and len(targets) == 1 and targets[0] in WINDOWS_PE:
            target = targets[0]
        else:
            raise ValueError("Use apply <tabela> <revisão> <fontes> ou verify <tabela> <revisão> <DLL> <alvo>.")
        table = load_table(Path(table_path))
        expected = expected_exports(table, int(revision))
        if not expected:
            print(f"Ordinais NFe: r{revision} anterior à referência da v0.4.0.")
            return 0
        path = Path(path)
        if mode == "apply":
            path = path / table["file"]
            source = path.read_bytes().decode("latin1")
            changed = pin_source(source, expected)
            if changed != source:
                path.write_bytes(changed.encode("latin1"))
        else:
            compare_exports(expected, read_pe_exports(path.read_bytes(), target))
            print(f"Ordinais NFe verificados: {path.name} ({len(expected)} exportações)")
    except (OSError, ValueError, struct.error) as error:
        print(f"Ordinais da NFe em {path}: {error}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
