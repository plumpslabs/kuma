import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  getWorkspaceInfo,
  findPackageForFile,
  getAffectedPackages,
  formatWorkspaceMap,
} from "../src/engine/workspaceIntelligence.js";

describe("Workspace Intelligence (Monorepo & Package Dependencies)", () => {
  let root: string;

  beforeAll(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "kuma-ws-"));
    fs.writeFileSync(
      path.join(root, "package.json"),
      JSON.stringify({ name: "root-pkg", version: "1.0.0", private: true, scripts: { test: "jest" } }),
    );
    fs.writeFileSync(path.join(root, "pnpm-workspace.yaml"), "packages:\n  - 'packages/*'\n");
    fs.mkdirSync(path.join(root, "src"), { recursive: true });
    fs.writeFileSync(path.join(root, "src/index.ts"), "export const root = 1;\n");
    for (const [name, dir] of [["@kuma/core", "packages/core"], ["@kuma/studio", "packages/studio"]]) {
      const pkgDir = path.join(root, dir);
      fs.mkdirSync(path.join(pkgDir, "src"), { recursive: true });
      fs.writeFileSync(
        path.join(pkgDir, "package.json"),
        JSON.stringify({
          name,
          version: "1.0.0",
          main: "src/index.ts",
          scripts: { test: "jest" },
          dependencies: name === "@kuma/studio" ? { "@kuma/core": "workspace:*" } : {},
        }),
      );
      fs.writeFileSync(path.join(pkgDir, "src/index.ts"), "export const x = 1;\n");
    }
  });

  afterAll(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });

  it("detects a pnpm workspace structure", async () => {
    const wsInfo = await getWorkspaceInfo(root, true);
    expect(wsInfo.isWorkspace).toBe(true);
    expect(wsInfo.type).toBe("pnpm");
    expect(wsInfo.packages.length).toBeGreaterThan(1);

    const rootPkg = wsInfo.packages.find((p) => p.isRoot);
    expect(rootPkg).toBeDefined();

    const studioPkg = wsInfo.packages.find((p) => p.name === "@kuma/studio");
    expect(studioPkg).toBeDefined();
    expect(studioPkg?.path).toContain("studio");
  });

  it("finds the correct owning package for a file", async () => {
    const wsInfo = await getWorkspaceInfo(root);

    const studioFile = "packages/studio/src/index.ts";
    const pkg = findPackageForFile(studioFile, wsInfo);
    expect(pkg).toBeDefined();
    expect(pkg?.name).toBe("@kuma/studio");

    const rootFile = "src/index.ts";
    const rootPkg = findPackageForFile(rootFile, wsInfo);
    expect(rootPkg).toBeDefined();
    expect(rootPkg?.isRoot).toBe(true);
  });

  it("calculates affected packages when files are modified", async () => {
    const wsInfo = await getWorkspaceInfo(root);
    const modifiedFiles = ["packages/studio/src/index.ts"];

    const affected = getAffectedPackages(modifiedFiles, wsInfo);
    expect(affected.directlyModifiedPackages.length).toBe(1);
    expect(affected.directlyModifiedPackages[0].name).toBe("@kuma/studio");
    expect(affected.affectedTestCommands.length).toBeGreaterThan(0);
    expect(affected.affectedTestCommands[0]).toContain("@kuma/studio");
  });

  it("formats a clean workspace map string", async () => {
    const wsInfo = await getWorkspaceInfo(root);
    const map = formatWorkspaceMap(wsInfo);

    expect(map).toContain("Workspace Repository Map");
    expect(map).toContain("@kuma/studio");
  });
});
