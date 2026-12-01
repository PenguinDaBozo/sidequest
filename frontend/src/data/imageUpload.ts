import { apiFetch } from "../api";
export type UploadedImage = { id: string; url: string; mimeType: "image/webp"; size: number; width: number; height: number };

const allowedTypes = new Map([
  ["image/jpeg", [".jpg", ".jpeg"]],
  ["image/png", [".png"]],
  ["image/webp", [".webp"]],
]);

export async function uploadImage(file: File, purpose: "quest" | "completion" | "message" | "profile"): Promise<UploadedImage> {
  const extensions = allowedTypes.get(file.type);
  const name = file.name.toLowerCase();
  if (!extensions || !extensions.some(extension => name.endsWith(extension)) || /\.[^.]+\.(?:jpg|jpeg|png|webp)$/i.test(name)) {
    throw new Error("Choose a JPEG, PNG, or WebP image with a matching file extension.");
  }
  if (file.size <= 0 || file.size > 5 * 1024 * 1024) throw new Error("Choose an image under 5 MB.");
  let bitmap: ImageBitmap;
  try { bitmap = await createImageBitmap(file); }
  catch { throw new Error("That image could not be opened. Choose a JPEG, PNG, or WebP image."); }
  const scale = Math.min(1, 4096 / bitmap.width, 4096 / bitmap.height, Math.sqrt(16_777_216 / (bitmap.width * bitmap.height)));
  const width = Math.max(1, Math.round(bitmap.width * scale));
  const height = Math.max(1, Math.round(bitmap.height * scale));
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d", { alpha: false });
  if (!context) { bitmap.close(); throw new Error("Your browser could not prepare that image."); }
  context.drawImage(bitmap, 0, 0, width, height);
  bitmap.close();
  const webp = await new Promise<Blob>((resolve, reject) => canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error("Your browser could not prepare that image.")), "image/webp", 0.84));
  if (webp.size <= 0 || webp.size > 5 * 1024 * 1024) throw new Error("The prepared image is too large. Choose a smaller image.");
  const safeName = `${file.name.replace(/\.[^.]+$/, "").slice(0, 90) || "sidequest-image"}.webp`;
  const data = new FormData();
  data.append("image", new File([webp], safeName, { type: "image/webp" }), safeName);
  const response = await apiFetch(`/api/images?purpose=${purpose}`, { method: "POST", body: data });
  const result = await response.json().catch(() => null);
  if (!response.ok || !result?.data?.id || !result?.data?.url) throw new Error(result?.msg ?? "Could not upload that image.");
  return result.data as UploadedImage;
}
