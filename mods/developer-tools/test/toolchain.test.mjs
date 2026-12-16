import assert from "node:assert/strict";
import { pickVersion, nodeDirs, envFor, command } from "../toolchain.js";

assert.equal(pickVersion(["v22.1.0", "v24.2.0", "v24.10.1", "v26.0.0", ".DS_Store"]), "v24.10.1");
assert.equal(pickVersion(["v22.1.0"]), null);

assert.deepEqual(nodeDirs({ home: "/h", brewPrefix: null, nvm: null, fnm: null }),
  ["/opt/homebrew/opt/node@24/bin", "/usr/local/opt/node@24/bin"]);
assert.equal(nodeDirs({ home: "/h", brewPrefix: "/b/node@24", nvm: "v24.1.0", fnm: null })[0], "/b/node@24/bin");
assert.ok(nodeDirs({ home: "/h", nvm: "v24.1.0" }).includes("/h/.nvm/versions/node/v24.1.0/bin"));

const web = { node: true, cmd: "npm start" };
const api = { dotnet: true, env: ["X=1"], cmd: "dotnet run" };
assert.deepEqual(envFor(web, { node: "" }), []);
assert.deepEqual(envFor(api, { dotnet: "/h/.dotnet" }), ["PATH=/h/.dotnet:$PATH", "DOTNET_ROOT=/h/.dotnet", "X=1"]);

assert.equal(command(web, "/d/RP_25", { node: "/n/bin" }, "npm ci"),
  "cd '/d/RP_25' && env PATH=/n/bin:$PATH npm ci && env PATH=/n/bin:$PATH npm start");
assert.equal(command(web, "/d/it's", { node: "" }), "cd '/d/it'\\''s' && npm start");
console.log("toolchain tests passed");
