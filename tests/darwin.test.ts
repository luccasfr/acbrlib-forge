import { expect, it } from "vitest";
import { stripNFeDarwinDebugFlag } from "../patches/darwin.ts";

const mode = (number: number, name: string, flags: string) =>
  `<Item${number} Name="${name}">\r\n  <CustomOptions Value="${flags}"/>\r\n</Item${number}>`;

it("retira só o -g do modo da NFe reaproveitado no macOS", () => {
  const windows = mode(1, "Win64-x86_64-MT", "-dMT -g");
  const linux = mode(2, "Linux-x86_64-MT", "-dMT -dNOGUI -dNOREPORT -g -gw2");
  const android = mode(3, "android-arm64-v8a", "-dMT -g");
  const project = [windows, linux, android].join("\r\n");
  expect(stripNFeDarwinDebugFlag(project)).toBe([windows, linux.replace(" -g ", " "), android].join("\r\n"));
});

it("preserva o projeto de uma revisão anterior sem a opção -g", () => {
  const project = mode(2, "Linux-x86_64-MT", "-dMT -dNOGUI -dNOREPORT");
  expect(stripNFeDarwinDebugFlag(project)).toBe(project);
});
