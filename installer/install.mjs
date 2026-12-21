#!/usr/bin/env node
/**
 * Zero-dependency installer for the effective-agents OpenCode V2 plugin.
 *
 * Usage:
 *   node installer/install.mjs                 # Install globally to ~/.config/opencode/plugins/effective-agents
 *   node installer/install.mjs --project       # Install to ./.opencode/plugins/effective-agents
 *   node installer/install.mjs --config-dir X  # Install to <X>/plugins/effective-agents
 *   node installer/install.mjs --uninstall     # Remove installed plugin directory
 *   node installer/install.mjs --dry-run       # Show planned actions without writing
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "..");
const PLUGIN_NAME = "effective-agents";

function parseArgs(argv) {
  const opts = {
    project: false,
    uninstall: false,
    dryRun: false,
    configDir: null,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--project") opts.project = true;
    else if (arg === "--uninstall") opts.uninstall = true;
    else if (arg === "--dry-run") opts.dryRun = true;
    else if (arg === "--config-dir" && argv[i + 1]) {
      opts.configDir = argv[++i];
    } else if (arg === "--help" || arg === "-h") {
      console.log(
        [
          "effective-agents installer",
          "  --project         Install into ./.opencode/plugins/effective-agents",
          "  --config-dir DIR  Install into <DIR>/plugins/effective-agents",
          "  --uninstall       Remove installed plugin directory",
          "  --dry-run         Print actions without modifying disk",
        ].join("\n"),
      );
      process.exit(0);
    }
  }
  return opts;
}

function resolveTargetDir(opts) {
  if (opts.configDir) {
    return path.resolve(opts.configDir, "plugins", PLUGIN_NAME);
  }
  if (opts.project) {
    return path.resolve(process.cwd(), ".opencode", "plugins", PLUGIN_NAME);
  }
  const xdg = process.env.XDG_CONFIG_HOME || path.join(os.homedir(), ".config");
  return path.join(xdg, "opencode", "plugins", PLUGIN_NAME);
}

function copyTree(srcDir, destDir) {
  fs.mkdirSync(destDir, { recursive: true });
  for (const entry of fs.readdirSync(srcDir, { withFileTypes: true })) {
    const srcPath = path.join(srcDir, entry.name);
    const destPath = path.join(destDir, entry.name);
    if (entry.isDirectory()) {
      copyTree(srcPath, destPath);
    } else if (entry.isFile()) {
      fs.copyFileSync(srcPath, destPath);
    }
  }
}

function buildRuntimePackageJson() {
  const pkg = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, "package.json"), "utf8"));
  return JSON.stringify(
    {
      name: pkg.name,
      version: pkg.version,
      description: pkg.description,
      type: "module",
      exports: {
        ".": "./src/server.js",
        "./server": "./src/server.js",
        "./tui": "./src/tui.tsx",
        "./rpc": "./src/rpc.js",
      },
      private: true,
    },
    null,
    2,
  );
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  const targetDir = resolveTargetDir(opts);

  if (opts.uninstall) {
    if (!fs.existsSync(targetDir)) {
      console.log(`[effective-agents] Not installed at ${targetDir}`);
      return;
    }
    if (opts.dryRun) {
      console.log(`[dry-run] Would remove ${targetDir}`);
      return;
    }
    fs.rmSync(targetDir, { recursive: true, force: true });
    console.log(`[effective-agents] Removed ${targetDir}`);
    return;
  }

  if (opts.dryRun) {
    console.log(`[dry-run] Would install plugin files into ${targetDir}`);
    return;
  }

  fs.rmSync(targetDir, { recursive: true, force: true });
  fs.mkdirSync(targetDir, { recursive: true });
  copyTree(path.join(REPO_ROOT, "src"), path.join(targetDir, "src"));
  copyTree(path.join(REPO_ROOT, "prompts"), path.join(targetDir, "prompts"));
  fs.writeFileSync(path.join(targetDir, "package.json"), `${buildRuntimePackageJson()}\n`, "utf8");

  console.log(`[effective-agents] Installed to ${targetDir}`);
  console.log("OpenCode watches plugin directories and reloads automatically (or run /reload).");
}

main();
