export interface PreparedImageAsset {
  dataUrl: string;
  mimeType: string;
  name: string;
  size: number;
  thumbnailDataUrl: string;
  thumbnailMimeType: string;
  thumbnailSize: number;
}

interface ProcessedImage {
  blob: Blob;
  mimeType: string;
}

const fullImageMaxDimension = 1200;
const thumbnailMaxDimension = 400;
const thumbnailMimeType = "image/jpeg";
const thumbnailQuality = 0.6;
const supportedImageTypes = new Set(["image/jpeg", "image/png", "image/webp"]);

export async function prepareImageAsset(file: File): Promise<PreparedImageAsset> {
  if (!isSupportedImage(file)) {
    throw new Error("Choose a JPEG, PNG, or WebP image.");
  }

  const fullImage = await resizeAndCompressImage(file);
  const thumbnail = await createThumbnail(fullImage.blob);

  return {
    dataUrl: await blobToDataUrl(fullImage.blob),
    mimeType: fullImage.mimeType,
    name: createImageName(file.name, fullImage.mimeType),
    size: fullImage.blob.size,
    thumbnailDataUrl: await blobToDataUrl(thumbnail),
    thumbnailMimeType,
    thumbnailSize: thumbnail.size,
  };
}

function isSupportedImage(file: File): boolean {
  return supportedImageTypes.has(file.type) || /\.(jpe?g|png|webp)$/i.test(file.name);
}

async function resizeAndCompressImage(file: File): Promise<ProcessedImage> {
  const dataUrl = await blobToDataUrl(file);
  const image = await loadImage(dataUrl);
  const dimensions = fitWithin(image.width, image.height, fullImageMaxDimension);
  const wasResized = dimensions.width !== image.width || dimensions.height !== image.height;
  const mimeType = getPreferredMimeType(file);
  const quality = getQuality(mimeType);
  const blob = await drawImageToBlob(image, dimensions.width, dimensions.height, mimeType, quality);

  if (blob.size >= file.size && !wasResized) {
    return { blob: file, mimeType: file.type || mimeType };
  }

  return { blob, mimeType };
}

async function createThumbnail(blob: Blob): Promise<Blob> {
  const url = URL.createObjectURL(blob);

  try {
    const image = await loadImage(url);
    const dimensions = fitWithin(image.width, image.height, thumbnailMaxDimension);
    return await drawImageToBlob(
      image,
      dimensions.width,
      dimensions.height,
      thumbnailMimeType,
      thumbnailQuality,
    );
  } finally {
    URL.revokeObjectURL(url);
  }
}

function fitWithin(width: number, height: number, maxDimension: number) {
  if (width > height && width > maxDimension) {
    return {
      height: Math.round((height * maxDimension) / width),
      width: maxDimension,
    };
  }

  if (height > maxDimension) {
    return {
      height: maxDimension,
      width: Math.round((width * maxDimension) / height),
    };
  }

  return { height, width };
}

function drawImageToBlob(
  image: HTMLImageElement,
  width: number,
  height: number,
  mimeType: string,
  quality: number,
): Promise<Blob> {
  return new Promise((resolve, reject) => {
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext("2d");

    if (!context) {
      reject(new Error("Image canvas is not available."));
      return;
    }

    context.drawImage(image, 0, 0, width, height);
    canvas.toBlob(
      (blob) => {
        if (blob) {
          resolve(blob);
          return;
        }
        reject(new Error("Image could not be processed."));
      },
      mimeType,
      quality,
    );
  });
}

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error("Image could not be loaded."));
    image.src = src;
  });
}

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(reader.error);
    reader.onload = () => resolve(String(reader.result ?? ""));
    reader.readAsDataURL(blob);
  });
}

function getPreferredMimeType(file: File): string {
  if (file.type === "image/png" || /\.png$/i.test(file.name)) {
    return "image/png";
  }

  if (file.type === "image/webp" || /\.webp$/i.test(file.name)) {
    return "image/webp";
  }

  return "image/jpeg";
}

function getQuality(mimeType: string): number {
  if (mimeType === "image/png") {
    return 0.8;
  }

  if (mimeType === "image/webp") {
    return 0.75;
  }

  return 0.7;
}

function createImageName(name: string, mimeType: string): string {
  const extension = getExtension(mimeType);
  const baseName = name.replace(/\.[^.]+$/, "").trim() || "image";
  return `${baseName}${extension}`;
}

function getExtension(mimeType: string): string {
  if (mimeType === "image/png") {
    return ".png";
  }

  if (mimeType === "image/webp") {
    return ".webp";
  }

  return ".jpg";
}
