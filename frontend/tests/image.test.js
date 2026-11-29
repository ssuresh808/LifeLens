import { test } from "node:test";
import assert from "node:assert/strict";
import {
  MAX_SIDE, READ_ERROR, THUMB_SIDE, createImageTools, dataUrlOf, fitWithin, splitDataUrl,
} from "../src/image.js";

// ---- Pure parts ----

test("fitWithin shrinks the longest side to the limit and keeps the proportions", () => {
  assert.deepEqual(fitWithin(4000, 3000, 1400), { width: 1400, height: 1050 });
  assert.deepEqual(fitWithin(3000, 4000, 1400), { width: 1050, height: 1400 });
  assert.deepEqual(fitWithin(1400, 1400, 1400), { width: 1400, height: 1400 });
});

test("fitWithin never enlarges a small picture", () => {
  assert.deepEqual(fitWithin(300, 200, 1400), { width: 300, height: 200 });
});

test("fitWithin never rounds a thin picture down to nothing", () => {
  assert.deepEqual(fitWithin(14000, 3, 1400), { width: 1400, height: 1 });
});

test("the size limits are the project's: 1400 for the upload, 320 for the thumbnail", () => {
  assert.equal(MAX_SIDE, 1400);
  assert.equal(THUMB_SIDE, 320);
});

test("splitDataUrl separates the media type from the base64", () => {
  assert.deepEqual(splitDataUrl("data:image/jpeg;base64,QUJD"), { mediaType: "image/jpeg", base64: "QUJD" });
  assert.equal(splitDataUrl("not a data url"), null);
});

test("dataUrlOf prefers the full picture, then the thumbnail, and copes with nothing", () => {
  assert.equal(dataUrlOf({ dataUrl: "data:x", base64: "QQ", thumb: "data:t" }), "data:x");
  assert.equal(dataUrlOf({ base64: "QQ", mediaType: "image/jpeg", thumb: "data:t" }), "data:image/jpeg;base64,QQ");
  assert.equal(dataUrlOf({ thumb: "data:t", mediaType: "image/jpeg" }), "data:t");
  assert.equal(dataUrlOf({}), "");
  assert.equal(dataUrlOf(null), "");
});

// ---- The browser steps, with the browser replaced by fakes ----

/** Canvases that write down what was done to them, and a decoder that answers by hand. */
function fakeBrowser({ width = 4000, height = 3000, decodeFails = false, encodeFails = false } = {}) {
  const canvases = [];
  const log = [];
  const env = {
    async decode(blob) {
      log.push("decode");
      if (decodeFails) throw new Error("EncodingError");
      return { source: { blob }, width, height, close: () => log.push("close") };
    },
    makeCanvas(w, h) {
      const calls = [];
      const ctx = {
        set fillStyle(v) { calls.push(["fillStyle", v]); },
        fillRect: (...a) => calls.push(["fillRect", ...a]),
        drawImage: (_src, ...a) => calls.push(["drawImage", ...a]),
      };
      const canvas = {
        width: w, height: h, calls,
        getContext: () => ctx,
        toBlob(cb, type, quality) {
          calls.push(["toBlob", type, quality]);
          cb(encodeFails ? null : { type, size: 3, tag: `${w}x${h}` });
        },
      };
      canvases.push(canvas);
      return canvas;
    },
    async blobOf(dataUrl) { return { type: "image/jpeg", from: dataUrl }; },
    async readDataUrl(blob) { return `data:${blob.type};base64,${blob.tag}`; },
  };
  return { env, canvases, log };
}

test("prepareImage resolves a 1400px JPEG at quality 0.85 and a 320px thumbnail", async () => {
  const b = fakeBrowser({ width: 4000, height: 3000 });
  const { prepareImage } = createImageTools(b.env);

  const got = await prepareImage({ type: "image/png" });

  assert.equal(got.mediaType, "image/jpeg");
  assert.equal(got.base64, "1400x1050");
  assert.equal(got.thumb, "data:image/jpeg;base64,320x240");
  const [full, thumb] = b.canvases;
  assert.deepEqual([full.width, full.height], [1400, 1050]);
  assert.deepEqual(full.calls.find((c) => c[0] === "toBlob"), ["toBlob", "image/jpeg", 0.85]);
  assert.deepEqual([thumb.width, thumb.height], [320, 240]);
});

test("prepareImage paints white before drawing, so transparency is not black", async () => {
  const b = fakeBrowser({ width: 100, height: 50 });
  const { prepareImage } = createImageTools(b.env);

  await prepareImage({ type: "image/png" });

  const names = b.canvases[0].calls.map((c) => c[0]);
  assert.deepEqual(names.slice(0, 3), ["fillStyle", "fillRect", "drawImage"]);
  assert.deepEqual(b.canvases[0].calls[0], ["fillStyle", "#fff"]);
  assert.deepEqual(b.canvases[0].calls[1], ["fillRect", 0, 0, 100, 50]);
});

test("prepareImage frees the decoded bitmap when it is done, and when it fails", async () => {
  const ok = fakeBrowser();
  await createImageTools(ok.env).prepareImage({});
  assert.ok(ok.log.includes("close"));

  const bad = fakeBrowser({ encodeFails: true });
  await assert.rejects(createImageTools(bad.env).prepareImage({}));
  assert.ok(bad.log.includes("close"));
});

test("a picture the browser cannot decode rejects with words a person can act on", async () => {
  const b = fakeBrowser({ decodeFails: true });
  const { prepareImage, downscale } = createImageTools(b.env);

  for (const run of [prepareImage, downscale]) {
    await assert.rejects(run({}), (err) => {
      assert.ok(err instanceof Error);
      assert.equal(err.message, READ_ERROR);
      assert.equal(err.message, "This browser can't read that image. Try a JPEG or PNG.");
      assert.doesNotMatch(err.message, /—/);
      return true;
    });
  }
});

test("a canvas that cannot encode rejects readably instead of hanging", async () => {
  const b = fakeBrowser({ encodeFails: true });
  await assert.rejects(createImageTools(b.env).prepareImage({}), { message: READ_ERROR });
});

test("a picture with no size is unreadable", async () => {
  const b = fakeBrowser({ width: 0, height: 0 });
  await assert.rejects(createImageTools(b.env).prepareImage({}), { message: READ_ERROR });
});

test("downscale still hands back dataUrl, mediaType and base64, plus the thumbnail", async () => {
  const b = fakeBrowser({ width: 800, height: 600 });
  const got = await createImageTools(b.env).downscale({ type: "image/jpeg" });

  assert.equal(got.dataUrl, "data:image/jpeg;base64,800x600");
  assert.equal(got.mediaType, "image/jpeg");
  assert.equal(got.base64, "800x600");
  assert.equal(got.thumb, "data:image/jpeg;base64,320x240");
});

test("makeThumb turns a data URL into a thumbnail data URL", async () => {
  const b = fakeBrowser({ width: 1400, height: 700 });
  const thumb = await createImageTools(b.env).makeThumb("data:image/jpeg;base64,QUJD");

  assert.equal(thumb, "data:image/jpeg;base64,320x160");
});

test("a data URL becomes a Blob without a network request", async () => {
  // In production the content policy refuses fetch("data:..."), which once
  // made every saved photo fail to shrink during the storage migration.
  const { blobFromDataUrl } = await import("../src/image.js");
  const realFetch = globalThis.fetch;
  globalThis.fetch = () => { throw new Error("fetch must not be used here"); };
  try {
    const blob = await blobFromDataUrl("data:image/png;base64," + Buffer.from([137, 80, 78, 71, 0, 255]).toString("base64"));
    assert.equal(blob.type, "image/png");
    assert.deepEqual([...new Uint8Array(await blob.arrayBuffer())], [137, 80, 78, 71, 0, 255]);
    await assert.rejects(() => blobFromDataUrl("not a data url"));
  } finally {
    globalThis.fetch = realFetch;
  }
});
