/** Must match the registration-photos limits in storage.rules. */
export const REGISTRATION_PHOTO_MAX_BYTES = 20 * 1024 * 1024;
export const REGISTRATION_PHOTO_ACCEPT = "image/*,.heic,.heif";

const TYPE_BY_EXTENSION: Record<string, string> = {
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  jfif: "image/jpeg",
  png: "image/png",
  webp: "image/webp",
  gif: "image/gif",
  heic: "image/heic",
  heif: "image/heif",
  avif: "image/avif",
  bmp: "image/bmp",
  tif: "image/tiff",
  tiff: "image/tiff",
};

function extensionOf(name: string): string {
  const match = /\.([a-z0-9]+)$/i.exec(name);
  return match ? match[1].toLowerCase() : "";
}

/** Image content type for an upload, or null when the file is not an accepted photo. */
export function registrationPhotoType(file: { name: string; type: string }): string | null {
  const type = (file.type || "").toLowerCase();
  const ext = extensionOf(file.name);
  if (type.startsWith("image/svg") || ext === "svg" || ext === "svgz") return null;
  if (type.startsWith("image/")) return type;
  // Some browsers report no type for HEIC and other less common photos.
  if (!type || type === "application/octet-stream") {
    return Object.prototype.hasOwnProperty.call(TYPE_BY_EXTENSION, ext)
      ? TYPE_BY_EXTENSION[ext]
      : null;
  }
  return null;
}

export function registrationPhotoError(file: {
  name: string;
  type: string;
  size: number;
}): string | null {
  if (!registrationPhotoType(file)) {
    return "Please choose a photo, such as a JPG, PNG, or HEIC image. PDFs and other files aren't accepted.";
  }
  if (file.size <= 0) return "That file is empty. Please choose another photo.";
  if (file.size >= REGISTRATION_PHOTO_MAX_BYTES) {
    return "That photo is too large. Please choose one under 20MB.";
  }
  return null;
}

/** Unique storage path that does not expose the original file name. */
export function registrationPhotoPath(
  eventId: string,
  file: { name: string; type: string }
): string {
  const type = registrationPhotoType(file) ?? "image/jpeg";
  const ext = extensionOf(file.name) || type.split("/")[1].replace(/[^a-z0-9]/g, "") || "jpg";
  const bytes = new Uint8Array(12);
  crypto.getRandomValues(bytes);
  const random = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  return `registration-photos/${eventId}/${Date.now()}_${random}.${ext.slice(0, 10)}`;
}
