import hashlib
import struct
from pathlib import Path
import sys
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
from nfe_ordinals import compare_exports, expected_exports, load_table, pin_source, read_pe_exports


def example_pe(*, base=1, function_rva=0x1100, index=0, name=b"NFE_Nome"):
    data = bytearray(1024)
    data[:2] = b"MZ"
    struct.pack_into("<I", data, 60, 64)
    data[64:68] = b"PE\0\0"
    struct.pack_into("<HHIIIHH", data, 68, 0x14C, 1, 0, 0, 0, 104, 0)
    struct.pack_into("<H", data, 88, 0x10B)
    struct.pack_into("<III", data, 180, 1, 0x1000, 0x100)
    struct.pack_into("<III", data, 204, 0x1000, 512, 512)
    struct.pack_into("<IIHHIIIIIII", data, 512, 0, 0, 0, 0, 0, base, 1, 1, 0x1028, 0x102C, 0x1030)
    struct.pack_into("<IIH", data, 552, function_rva, 0x1032, index)
    data[562:562 + len(name)] = name
    return bytes(data)


class NfeOrdinalsTest(unittest.TestCase):
    def test_revision_controls_when_exports_are_available(self):
        table = load_table()
        self.assertEqual(expected_exports(table, 48680), {})
        previous = expected_exports(table, 48681)
        candidate = expected_exports(table, 49443)
        self.assertEqual(len(previous), 53)
        self.assertEqual(previous["NFE_Inicializar"], 53)
        # Impressão digital dos pares extraídos das duas DLLs publicadas na v0.4.0.
        fingerprint = "".join(f"{ordinal}:{name}\n" for name, ordinal in previous.items())
        self.assertEqual(
            hashlib.sha256(fingerprint.encode("ascii")).hexdigest(),
            "44704224acc2fbde1632425d680be2a227484eae184ac93cfc852fc08e5ef426",
        )
        self.assertEqual(candidate, previous | {"NFE_ObterListaChaves": 54, "NFE_ObterDownloadXml": 55})

    def test_pins_source_without_reordering_and_is_idempotent(self):
        source = "exports\r\n  // funções\r\n  NFE_Nome,\r\n  NFE_Versao;\r\n"
        expected = {"NFE_Nome": 2, "NFE_Versao": 1}
        pinned = pin_source(source, expected)
        self.assertEqual(pinned, source.replace("NFE_Nome", "NFE_Nome {$IFDEF MSWINDOWS}index 2{$ENDIF}")
                         .replace("NFE_Versao", "NFE_Versao {$IFDEF MSWINDOWS}index 1{$ENDIF}"))
        self.assertEqual(pin_source(pinned, expected), pinned)

    def test_rejects_changed_source_and_reused_ordinals(self):
        invalid_sources = (
            "exports\n  NFE_Novo;",
            "exports\n  NFE_Nome, NFE_Nome;",
            "exports\n  NFE_Nome index 2;",
            "exports\n  NFE_Nome;\nexports\n  NFE_Nome;",
            "exports\n  NFE_Nome {$IFDEF MSWINDOWS}index 2{$ENDIF};",
        )
        for source in invalid_sources:
            with self.subTest(source=source), self.assertRaises(ValueError):
                pin_source(source, {"NFE_Nome": 1})
        table = load_table()
        table["exports"][-1]["ordinal"] = 53
        with self.assertRaisesRegex(ValueError, "Entrada inválida"):
            expected_exports(table, 49443)

    def test_uses_real_pe_ordinals_and_rejects_missing_or_forwarded_exports(self):
        self.assertEqual(read_pe_exports(example_pe(), "windows-i386"), {"NFE_Nome": 1})
        with self.assertRaisesRegex(ValueError, "Arquitetura PE"):
            read_pe_exports(example_pe(), "windows-x86_64")
        for invalid in (example_pe(base=2), example_pe(function_rva=0x1060), example_pe(index=1)):
            with self.assertRaises(ValueError):
                read_pe_exports(invalid)
        with self.assertRaisesRegex(ValueError, "NFE_Nome: 53 → 1"):
            compare_exports({"NFE_Nome": 53}, read_pe_exports(example_pe()))
        with self.assertRaisesRegex(ValueError, "NFE_Novo"):
            compare_exports({"NFE_Nome": 1}, read_pe_exports(example_pe(name=b"NFE_Novo")))
