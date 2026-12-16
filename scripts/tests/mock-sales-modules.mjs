import fs from "node:fs";
import Module from "node:module";
import path from "node:path";
import ts from "typescript";
import { fileURLToPath } from "node:url";

export const loadTypeScript = Module.createRequire(import.meta.url);

export function mockSalesModules(stubs) {
  const load = Module._load;
  const resolve = Module._resolveFilename;
  const root = fileURLToPath(new URL("../../", import.meta.url));
  Module._resolveFilename = function (id, ...args) {
    return resolve.call(this, id.startsWith("@/") ? path.join(root, "src", id.slice(2)) : id, ...args);
  };
  Module._load = function (id, parent, ...args) {
    if (id === "server-only") return {};
    const stub = stubs(id, (parent?.filename ?? "").replaceAll("\\", "/"));
    return stub ?? load.call(this, id, parent, ...args);
  };
  loadTypeScript.extensions[".ts"] = (module, filename) => {
    const source = fs.readFileSync(filename, "utf8");
    const { outputText } = ts.transpileModule(source, {
      compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
    });
    module._compile(outputText, filename);
  };
  globalThis.fetch = async () => { throw new Error("Live HTTP is forbidden in sales mock tests"); };
}

