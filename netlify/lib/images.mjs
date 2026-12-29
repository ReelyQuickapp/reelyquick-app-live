const MIN_SIDE = 300;
const MIN_ASPECT = 0.4;
const MAX_ASPECT = 2.5;
const MAX_BYTES = 1_800_000;

function readUInt32(bytes, offset) {
  return ((bytes[offset] << 24) | (bytes[offset + 1] << 16) | (bytes[offset + 2] << 8) | bytes[offset + 3]) >>> 0;
}

export function decodeDataImage(dataUri) {
  if (typeof dataUri !== "string") return null;
  const match = dataUri.match(/^data:(image\/(?:jpeg|jpg|png|webp));base64,([A-Za-z0-9+/=\s]+)$/i);
  if (!match) return null;
  const mime = match[1].toLowerCase() === "image/jpg" ? "image/jpeg" : match[1].toLowerCase();
  const bytes = Buffer.from(match[2].replace(/\s/g, ""), "base64");
  if (!bytes.length || bytes.length > MAX_BYTES) return null;
  return { mime, bytes };
}

export function readImageSize(bytes, mime) {
  if (mime === "image/png") {
    if (bytes.length < 24) return null;
    if (bytes[0] !== 0x89 || bytes[1] !== 0x50) return null;
    return { width: readUInt32(bytes, 16), height: readUInt32(bytes, 20) };
  }
  if (mime === "image/jpeg") {
    let offset = 2;
    while (offset + 9 < bytes.length) {
      if (bytes[offset] !== 0xff) return null;
      const marker = bytes[offset + 1];
      const size = (bytes[offset + 2] << 8) | bytes[offset + 3];
      if (marker >= 0xc0 && marker <= 0xc3) {
        return { height: (bytes[offset + 5] << 8) | bytes[offset + 6], width: (bytes[offset + 7] << 8) | bytes[offset + 8] };
      }
      offset += 2 + size;
    }
  }
  return null;
}

export function validateImageBuffer(image) {
  if (!image) return { ok: false, error: "Images must be JPEG or PNG data under 1.8 MB." };
  const size = readImageSize(image.bytes, image.mime);
  if (!size?.width || !size?.height) return { ok: false, error: "Could not read image dimensions." };
  if (size.width < MIN_SIDE || size.height < MIN_SIDE) {
    return { ok: false, error: "Each photo must be at least 300×300 pixels." };
  }
  const aspect = size.width / size.height;
  if (aspect < MIN_ASPECT || aspect > MAX_ASPECT) {
    return { ok: false, error: "Each photo aspect ratio must be between 0.4 and 2.5." };
  }
  return { ok: true, ...size };
}

export async function uploadFalImage(falKey, image, fileName) {
  const fetchImpl = globalThis.__RQ_FETCH || fetch;
  const initiate = await fetchImpl("https://rest.fal.ai/storage/upload/initiate?storage_type=fal-cdn-v3", {
    method: "POST",
    headers: {
      Authorization: `Key ${falKey}`,
      "Content-Type": "application/json",
      "X-Fal-Object-Lifecycle-Preference": JSON.stringify({ expiration_duration_seconds: 3600 }),
    },
    body: JSON.stringify({ file_name: fileName, content_type: image.mime }),
  });
  const issued = await initiate.json().catch(() => ({}));
  if (!initiate.ok || !issued.upload_url || !issued.file_url) {
    throw new Error("Unable to upload image to fal.");
  }
  const put = await fetchImpl(issued.upload_url, {
    method: "PUT",
    headers: { "Content-Type": image.mime },
    body: image.bytes,
  });
  if (!put.ok) throw new Error("Unable to upload image to fal.");
  return issued.file_url;
}
