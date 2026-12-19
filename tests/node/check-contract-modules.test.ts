import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import {
  checkContractModules,
  DEFAULT_ALLOWLIST_PATH,
  DEFAULT_CONTRACTS_ROOT,
  loadAllowlist,
} from "../../scripts/ci/check-contract-modules.mjs";

function withTempWorkspace(
  files: Record<string, string>,
  fn: (rootDir: string) => void,
): void {
  const tmpDir = mkdtempSync(path.join(os.tmpdir(), "mimir-contract-mods-"));
  try {
    for (const [relPath, content] of Object.entries(files)) {
      const fullPath = path.join(tmpDir, relPath);
      mkdirSync(path.dirname(fullPath), { recursive: true });
      writeFileSync(fullPath, content, "utf8");
    }
    fn(tmpDir);
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
}

describe("check-contract-modules", () => {
  it("passes on a clean synthetic crate with declared tests and valid module calls", () => {
    withTempWorkspace(
      {
        "demo-crate/src/lib.rs": [
          "mod fees;",
          "mod storage;",
          "#[cfg(test)]",
          "mod test_fees;",
        ].join("\n"),
        "demo-crate/src/fees.rs": [
          "pub fn calc_fee(amount: i128) -> i128 { amount / 100 }",
          "pub use crate::storage::read_bps;",
        ].join("\n"),
        "demo-crate/src/storage.rs": "pub fn read_bps() -> u32 { 100 }\n",
        "demo-crate/src/test_fees.rs": [
          "#[test]",
          "fn checks_fee() {",
          "    let _ = crate::fees::calc_fee(1000);",
          "    let _ = fees::read_bps();",
          "    // fees::nonexistent_in_comment();",
          '    let _msg = "fees::nonexistent_in_string()";',
          "}",
        ].join("\n"),
      },
      (root) => {
        const report = checkContractModules({
          contractsRoot: root,
          repoRoot: root,
          allowlist: { undeclaredTestModules: [], missingModuleFunctions: [] },
        });
        assert.equal(report.ok, true);
        assert.deepEqual(report.crates, ["demo-crate"]);
        assert.equal(report.findings.length, 0);
        assert.equal(report.checkedCalls, 2);
      },
    );
  });

  it("reports undeclared test_*.rs files including commented-out declarations", () => {
    withTempWorkspace(
      {
        "demo-crate/src/lib.rs": [
          "mod fees;",
          "// mod test_orphan;",
          "/* #[cfg(test)] mod test_block_comment; */",
        ].join("\n"),
        "demo-crate/src/fees.rs": "pub fn ok() {}\n",
        "demo-crate/src/test_orphan.rs": "#[test] fn a() {}\n",
        "demo-crate/src/test_block_comment.rs": "#[test] fn b() {}\n",
      },
      (root) => {
        const report = checkContractModules({
          contractsRoot: root,
          repoRoot: root,
          allowlist: { undeclaredTestModules: [], missingModuleFunctions: [] },
        });
        assert.equal(report.ok, false);
        assert.equal(report.findings.length, 2);
        assert.deepEqual(
          report.findings.map((f) => ({ code: f.code, module: f.module })),
          [
            { code: "UNDECLARED_TEST_MODULE", module: "test_block_comment" },
            { code: "UNDECLARED_TEST_MODULE", module: "test_orphan" },
          ],
        );
      },
    );
  });

  it("reports module::fn( calls whose target module lacks that function", () => {
    withTempWorkspace(
      {
        "demo-crate/src/lib.rs": "mod fees;\n#[cfg(test)]\nmod test_calls;\n",
        "demo-crate/src/fees.rs": "pub fn existing_fn() -> u32 { 1 }\n",
        "demo-crate/src/test_calls.rs": [
          "fn run() {",
          "    let _ = fees::existing_fn();",
          "    let _ = fees::missing_fn();",
          "    let _ = crate::fees::missing_generic::<u64>();",
          "}",
        ].join("\n"),
      },
      (root) => {
        const report = checkContractModules({
          contractsRoot: root,
          repoRoot: root,
          allowlist: { undeclaredTestModules: [], missingModuleFunctions: [] },
        });
        assert.equal(report.ok, false);
        assert.equal(report.findings.length, 2);
        assert.equal(report.findings[0].code, "MISSING_MODULE_FUNCTION");
        assert.equal(report.findings[0].module, "fees");
        assert.equal(report.findings[0].function, "missing_fn");
        assert.equal(report.findings[0].line, 3);
        assert.equal(report.findings[1].function, "missing_generic");
        assert.equal(report.findings[1].line, 4);
      },
    );
  });

  it("honors allowlist entries for intentional exceptions and rejects entries without reason", () => {
    withTempWorkspace(
      {
        "demo-crate/src/lib.rs": "mod fees;\n#[cfg(test)]\nmod test_calls;\n",
        "demo-crate/src/fees.rs": "pub fn ok() {}\n",
        "demo-crate/src/test_orphan.rs": "#[test] fn a() {}\n",
        "demo-crate/src/test_calls.rs": "fn run() { fees::macro_generated(); }\n",
        "allowlist.json": JSON.stringify({
          undeclaredTestModules: [
            {
              crate: "demo-crate",
              module: "test_orphan",
              reason: "Intentional fixture module",
            },
          ],
          missingModuleFunctions: [
            {
              crate: "demo-crate",
              file: "demo-crate/src/test_calls.rs",
              module: "fees",
              function: "macro_generated",
              reason: "Generated by macro",
            },
          ],
        }),
        "bad-allowlist.json": JSON.stringify({
          undeclaredTestModules: [{ crate: "demo-crate", module: "test_orphan", reason: "  " }],
        }),
      },
      (root) => {
        const report = checkContractModules({
          contractsRoot: root,
          repoRoot: root,
          allowlistPath: path.join(root, "allowlist.json"),
        });
        assert.equal(report.ok, true);
        assert.equal(report.findings.length, 0);

        assert.throws(
          () => loadAllowlist(path.join(root, "bad-allowlist.json")),
          /requires crate, module, and non-empty reason/,
        );
      },
    );
  });

  it("passes on the repository's real contracts-soroban workspace", () => {
    const report = checkContractModules({
      contractsRoot: DEFAULT_CONTRACTS_ROOT,
      allowlistPath: DEFAULT_ALLOWLIST_PATH,
    });
    assert.equal(report.ok, true, JSON.stringify(report.findings, null, 2));
    assert.ok(report.crates.includes("mimir-market"));
    assert.ok(report.crates.includes("mimir-squad"));
  });
});
