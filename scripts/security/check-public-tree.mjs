// Run against the exact exported Git tree, before tests create runtime state.
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
const root = process.argv[2];
if (!root) throw Error("Pass the path of an exported Git tree.");
const restricted = /(?:^|\/)(?:\.env(?:\..*)?|\.aws|\.ssh|\.npmrc|node_modules|\.claude|\.codex|releases|logs|dist)(?:\/|$)|\.(?:sqlite(?:3)?(?:-wal|-shm)?|db|jsonl|log|zip|pem|p12|key|rej)$/i;
const runtime = /^server\/(?:scheduler\/state|clinic\/state|payment_reconciliation\/state|shared\/actions\/state|shared\/memory\/entries|telemetry\/events|eval\/runs|denials_appeals\/(?:case_log|knowledge_base))\//;
function check(dir) {
  for (const entry of readdirSync(dir,{withFileTypes:true})) {
    const path = join(dir,entry.name), name = relative(root,path);
    if (entry.isSymbolicLink()) throw Error("Unexpected symlink: " + name);
    if (name === ".env.example") {
      const values = readFileSync(path,"utf8").split(/\r?\n/);
      for (const line of values) {
        if (/^[A-Z0-9_]*(?:KEY|TOKEN|SECRET|PASS|PASSWORD|ACCOUNT_SID)\s*=\s*\S/i.test(line)) throw Error("Credential value in environment template.");
      }
      continue;
    }
    if (restricted.test(name) || (runtime.test(name) && !name.endsWith("/.gitkeep"))) throw Error("Private or generated path in release: " + name);
    if (entry.isDirectory()) check(path);
  }
}
check(root);
