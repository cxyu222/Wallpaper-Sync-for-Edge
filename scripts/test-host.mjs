import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { resolve } from "node:path";

const hostPath = resolve("native/WallpaperSyncHost.exe");
const mediaPath = process.argv[2] ? resolve(process.argv[2]) : null;

if (!existsSync(hostPath)) {
  console.error(`Host not found: ${hostPath}`);
  process.exit(1);
}

const env = { ...process.env };
if (mediaPath) {
  if (!existsSync(mediaPath)) {
    console.error(`Media not found: ${mediaPath}`);
    process.exit(1);
  }
  env.WE_SYNC_DEBUG_MEDIA = mediaPath;
}

const child = spawn(hostPath, [], {
  env,
  stdio: ["pipe", "pipe", "inherit"],
  windowsHide: true,
});

function send(message) {
  const payload = Buffer.from(JSON.stringify(message), "utf8");
  const header = Buffer.alloc(4);
  header.writeUInt32LE(payload.length, 0);
  child.stdin.write(Buffer.concat([header, payload]));
}

function readMessage() {
  return new Promise((resolveMessage, reject) => {
    let buffered = Buffer.alloc(0);
    let expected = null;

    function onData(chunk) {
      buffered = Buffer.concat([buffered, chunk]);
      while (true) {
        if (expected === null) {
          if (buffered.length < 4) return;
          expected = buffered.readUInt32LE(0);
          buffered = buffered.subarray(4);
        }
        if (buffered.length < expected) return;
        const payload = buffered.subarray(0, expected);
        buffered = buffered.subarray(expected);
        expected = null;
        cleanup();
        try {
          resolveMessage(JSON.parse(payload.toString("utf8")));
        } catch (error) {
          reject(error);
        }
        return;
      }
    }

    function onError(error) {
      cleanup();
      reject(error);
    }

    function cleanup() {
      child.stdout.off("data", onData);
      child.stdout.off("error", onError);
    }

    child.stdout.on("data", onData);
    child.stdout.on("error", onError);
  });
}

const timeout = setTimeout(() => {
  console.error("Timed out waiting for native host");
  child.kill();
  process.exit(1);
}, 15000);

try {
  send({ cmd: "init" });
  const result = await readMessage();
  console.log(JSON.stringify(result, null, 2));

  if (result.ok && result.url) {
    const fullResponse = await fetch(result.url);
    console.log("GET full:", fullResponse.status, fullResponse.headers.get("content-type"), fullResponse.headers.get("content-length"));
    await fullResponse.arrayBuffer();

    const rangeResponse = await fetch(result.url, { headers: { Range: "bytes=0-99" } });
    const rangeBody = await rangeResponse.arrayBuffer();
    console.log("GET range:", rangeResponse.status, rangeResponse.headers.get("content-range"), rangeBody.byteLength);
  }

  send({ cmd: "shutdown" });
} catch (error) {
  console.error(error);
  process.exitCode = 1;
} finally {
  clearTimeout(timeout);
  child.stdin.end();
  await new Promise((resolveExit) => child.once("exit", resolveExit));
}
