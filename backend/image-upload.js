import multer from "multer";
import path from "node:path";

const MiB = 1024 * 1024;
export const MAX_IMAGE_BYTES = boundedInteger(process.env.MAX_IMAGE_BYTES, 5 * MiB, 64 * 1024, 20 * MiB);
export const MAX_IMAGE_WIDTH = boundedInteger(process.env.MAX_IMAGE_WIDTH, 4096, 64, 8192);
export const MAX_IMAGE_HEIGHT = boundedInteger(process.env.MAX_IMAGE_HEIGHT, 4096, 64, 8192);
export const MAX_IMAGE_PIXELS = boundedInteger(process.env.MAX_IMAGE_PIXELS, 16_777_216, 4096, 67_108_864);
export const MAX_CONCURRENT_IMAGE_UPLOADS = boundedInteger(process.env.MAX_CONCURRENT_IMAGE_UPLOADS, 3, 1, 16);
export const MAX_MESSAGE_IMAGES = 3;

const extensions = new Map([[".webp", "webp"]]);
const mimeTypes = new Map([["webp", "image/webp"]]);

let activeUploads = 0;
const receiveSingleFile = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_IMAGE_BYTES, files: 1, fields: 0, parts: 1, fieldNameSize: 32, headerPairs: 32 },
  fileFilter(_req, file, callback) {
    const name = file.originalname;
    const extension = path.extname(name).toLowerCase();
    const format = extensions.get(extension);
    const stem = path.basename(name, path.extname(name));
    const safeName = name.length <= 120 && !/[\\/\u0000-\u001f]/.test(name)
      && !stem.includes(".") && /^[\p{L}\p{N}_ -]{1,100}$/u.test(stem);
    if (!safeName || !format || file.mimetype !== mimeTypes.get(format)) {
      const error = new Error("Use a .webp image with matching image contents.");
      error.code = "INVALID_IMAGE_TYPE";
      callback(error);
      return;
    }
    callback(null, true);
  },
}).single("image");

function boundedInteger(value, fallback, minimum, maximum) {
  const parsed = Number.parseInt(value ?? "", 10);
  return Number.isSafeInteger(parsed) && parsed >= minimum && parsed <= maximum ? parsed : fallback;
}

function webpMetadata(buffer) {
  if (buffer.length < 30 || buffer.toString("ascii", 0, 4) !== "RIFF" || buffer.toString("ascii", 8, 12) !== "WEBP") return null;
  const riffLength = buffer.readUInt32LE(4) + 8;
  if (riffLength !== buffer.length) return null;
  let width = 0, height = 0, animated = false, offset = 12;
  while (offset + 8 <= buffer.length) {
    const kind = buffer.toString("ascii", offset, offset + 4);
    const length = buffer.readUInt32LE(offset + 4);
    const start = offset + 8;
    const end = start + length;
    if (end > buffer.length) return null;
    if (kind === "ANIM" || kind === "ANMF") animated = true;
    if (kind === "VP8X" && length >= 10) {
      animated ||= (buffer[start] & 0x02) !== 0;
      width = 1 + buffer[start + 4] + (buffer[start + 5] << 8) + (buffer[start + 6] << 16);
      height = 1 + buffer[start + 7] + (buffer[start + 8] << 8) + (buffer[start + 9] << 16);
    } else if (kind === "VP8 " && length >= 10 && buffer[start + 3] === 0x9d && buffer[start + 4] === 0x01 && buffer[start + 5] === 0x2a) {
      width = buffer.readUInt16LE(start + 6) & 0x3fff;
      height = buffer.readUInt16LE(start + 8) & 0x3fff;
    } else if (kind === "VP8L" && length >= 5 && buffer[start] === 0x2f) {
      width = 1 + buffer[start + 1] + ((buffer[start + 2] & 0x3f) << 8);
      height = 1 + (buffer[start + 2] >> 6) + (buffer[start + 3] << 2) + ((buffer[start + 4] & 0x0f) << 10);
    }
    offset = end + (length % 2);
  }
  return offset === buffer.length && width > 0 && height > 0 ? { width, height, animated } : null;
}

function uploadError(res, error) {
  if (error?.code === "LIMIT_FILE_SIZE") return res.status(413).json({ msg: `Choose an image no larger than ${Math.floor(MAX_IMAGE_BYTES / MiB)} MB.` });
  if (error?.code === "LIMIT_UNEXPECTED_FILE" || error?.code === "LIMIT_FILE_COUNT" || error?.code === "LIMIT_PART_COUNT" || error?.code === "LIMIT_FIELD_COUNT") return res.status(400).json({ msg: "Upload one image in the image field." });
  if (error?.code === "INVALID_IMAGE_TYPE") return res.status(415).json({ msg: error.message });
  return res.status(400).json({ msg: "The image upload could not be read." });
}

export function receiveImage(req, res, next) {
  if (activeUploads >= MAX_CONCURRENT_IMAGE_UPLOADS) return res.status(503).json({ msg: "Image uploads are busy. Please try again shortly." });
  activeUploads += 1;
  let released = false;
  const release = () => {
    if (released) return;
    released = true;
    activeUploads = Math.max(0, activeUploads - 1);
  };
  res.once("finish", release);
  res.once("close", release);
  req.once("aborted", release);
  receiveSingleFile(req, res, error => {
    if (error) {
      release();
      uploadError(res, error);
      return;
    }
    next();
  });
}

export async function sanitizeImage(file) {
  if (!file?.buffer?.length || file.buffer.length > MAX_IMAGE_BYTES) throw imageError("The image is empty or too large.");
  const extensionFormat = extensions.get(path.extname(file.originalname).toLowerCase());
  if (extensionFormat !== "webp" || file.mimetype !== "image/webp") throw imageError("Images must be converted to a static WebP before upload.");
  const metadata = webpMetadata(file.buffer);
  if (!metadata || metadata.animated) throw imageError("Use one valid, non-animated WebP image.");
  if (metadata.width > MAX_IMAGE_WIDTH || metadata.height > MAX_IMAGE_HEIGHT || metadata.width * metadata.height > MAX_IMAGE_PIXELS) {
    throw imageError("Use one image no larger than 4096 × 4096 pixels.");
  }
  return { buffer: file.buffer, width: metadata.width, height: metadata.height, size: file.buffer.length, format: "webp", mimeType: "image/webp" };
}

function imageError(message) {
  const error = new Error(message);
  error.statusCode = 415;
  return error;
}

export const imageUploadLimits = Object.freeze({ MAX_IMAGE_BYTES, MAX_IMAGE_WIDTH, MAX_IMAGE_HEIGHT, MAX_IMAGE_PIXELS, MAX_CONCURRENT_IMAGE_UPLOADS });
