import { normalizeWorkspace, type PlanAsset, type PlanWorkspace } from "../shared/plan.js";

interface ArchiveManifest {
  assets: Array<{
    createdAt: string;
    id: string;
    mimeType: string;
    name: string;
    path: string;
    size: number;
    thumbnailMimeType: string;
    thumbnailPath: string;
    thumbnailSize: number;
  }>;
  format: "mikroplan-archive";
  version: 1;
}

interface ZipEntry {
  data: Uint8Array;
  name: string;
}

const encoder = new TextEncoder();
const decoder = new TextDecoder();
const zipMimeType = "application/zip";

export function isWorkspaceArchive(file: File): boolean {
  return file.name.toLowerCase().endsWith(".zip") || file.type === zipMimeType;
}

export async function createWorkspaceArchive(workspace: PlanWorkspace): Promise<Blob> {
  const normalized = normalizeWorkspace(workspace);
  const manifest: ArchiveManifest = {
    assets: normalized.assets.map((asset) => ({
      createdAt: asset.createdAt,
      id: asset.id,
      mimeType: asset.mimeType,
      name: asset.name,
      path: getAssetPath(asset),
      size: asset.size,
      thumbnailMimeType: asset.thumbnailMimeType,
      thumbnailPath: getThumbnailAssetPath(asset),
      thumbnailSize: asset.thumbnailSize,
    })),
    format: "mikroplan-archive",
    version: 1,
  };
  const workspaceJson = {
    ...normalized,
    assets: manifest.assets.map(({ path: _path, ...asset }) => asset),
  };
  const files: ZipEntry[] = [
    { data: encoder.encode(`${JSON.stringify(workspaceJson, null, 2)}\n`), name: "workspace.json" },
    { data: encoder.encode(`${JSON.stringify(manifest, null, 2)}\n`), name: "manifest.json" },
    ...normalized.assets.map((asset) => ({
      data: dataUrlToBytes(asset.dataUrl),
      name: getAssetPath(asset),
    })),
    ...normalized.assets.map((asset) => ({
      data: dataUrlToBytes(asset.thumbnailDataUrl),
      name: getThumbnailAssetPath(asset),
    })),
  ];

  return writeZip(files);
}

export async function importWorkspaceArchive(file: File): Promise<PlanWorkspace> {
  const files = await readZip(file);
  const workspaceFile = files.get("workspace.json");

  if (!workspaceFile) {
    throw new Error("Archive is missing workspace.json.");
  }

  const manifestFile = files.get("manifest.json");
  const manifest = parseManifest(manifestFile);
  const workspace = parseWorkspace(decoder.decode(workspaceFile));

  workspace.assets = manifest.assets.flatMap((asset) => {
    const data = files.get(asset.path);
    const thumbnail = files.get(asset.thumbnailPath);

    if (!data) {
      return [];
    }

    return [
      {
        createdAt: asset.createdAt,
        dataUrl: `data:${asset.mimeType};base64,${bytesToBase64(data)}`,
        id: asset.id,
        mimeType: asset.mimeType,
        name: asset.name,
        size: asset.size,
        thumbnailDataUrl: thumbnail
          ? `data:${asset.thumbnailMimeType};base64,${bytesToBase64(thumbnail)}`
          : `data:${asset.mimeType};base64,${bytesToBase64(data)}`,
        thumbnailMimeType: thumbnail ? asset.thumbnailMimeType : asset.mimeType,
        thumbnailSize: thumbnail ? asset.thumbnailSize : asset.size,
      },
    ];
  });

  return normalizeWorkspace(workspace);
}

function parseManifest(manifestFile: Uint8Array | undefined): ArchiveManifest {
  if (!manifestFile) {
    return { assets: [], format: "mikroplan-archive", version: 1 };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(decoder.decode(manifestFile));
  } catch {
    throw new Error("Archive manifest.json is not valid JSON.");
  }

  const manifest = parsed as Partial<ArchiveManifest> | null;

  if (!manifest || typeof manifest !== "object") {
    throw new Error("Archive manifest.json must be an object.");
  }

  if (manifest.format !== "mikroplan-archive") {
    throw new Error("Archive manifest.json has an unsupported format.");
  }

  if (manifest.version !== 1) {
    throw new Error(`Archive format version ${String(manifest.version)} is not supported.`);
  }

  return {
    assets: Array.isArray(manifest.assets) ? manifest.assets : [],
    format: "mikroplan-archive",
    version: 1,
  };
}

function parseWorkspace(source: string): Partial<PlanWorkspace> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(source);
  } catch {
    throw new Error("Archive workspace.json is not valid JSON.");
  }

  if (!parsed || typeof parsed !== "object") {
    throw new Error("Archive workspace.json must be an object.");
  }

  return parsed as Partial<PlanWorkspace>;
}

function writeZip(files: ZipEntry[]): Blob {
  const parts: Uint8Array[] = [];
  const centralDirectory: Uint8Array[] = [];
  let offset = 0;

  for (const file of files) {
    const name = encoder.encode(file.name);
    const crc = crc32(file.data);
    const localHeader = createLocalHeader(name, crc, file.data.length);
    parts.push(localHeader, file.data);
    centralDirectory.push(createCentralDirectoryHeader(name, crc, file.data.length, offset));
    offset += localHeader.length + file.data.length;
  }

  const centralDirectoryOffset = offset;
  for (const header of centralDirectory) {
    parts.push(header);
    offset += header.length;
  }
  parts.push(
    createEndOfCentralDirectory(
      files.length,
      offset - centralDirectoryOffset,
      centralDirectoryOffset,
    ),
  );

  return new Blob(parts.map(toBlobPart), { type: zipMimeType });
}

async function readZip(file: File): Promise<Map<string, Uint8Array>> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const endOffset = findEndOfCentralDirectory(bytes);
  const entryCount = view.getUint16(endOffset + 10, true);
  let centralDirectoryOffset = view.getUint32(endOffset + 16, true);
  const files = new Map<string, Uint8Array>();

  for (let index = 0; index < entryCount; index++) {
    if (centralDirectoryOffset + 46 > bytes.length) {
      throw new Error("Archive central directory is truncated.");
    }

    if (view.getUint32(centralDirectoryOffset, true) !== 0x02014b50) {
      throw new Error("Archive central directory is invalid.");
    }

    const method = view.getUint16(centralDirectoryOffset + 10, true);
    const compressedSize = view.getUint32(centralDirectoryOffset + 20, true);
    const nameLength = view.getUint16(centralDirectoryOffset + 28, true);
    const extraLength = view.getUint16(centralDirectoryOffset + 30, true);
    const commentLength = view.getUint16(centralDirectoryOffset + 32, true);
    const localHeaderOffset = view.getUint32(centralDirectoryOffset + 42, true);
    const expectedCrc = view.getUint32(centralDirectoryOffset + 16, true);
    const name = decoder.decode(
      bytes.subarray(centralDirectoryOffset + 46, centralDirectoryOffset + 46 + nameLength),
    );

    if (centralDirectoryOffset + 46 + nameLength + extraLength + commentLength > bytes.length) {
      throw new Error("Archive central directory is truncated.");
    }

    if (method !== 0) {
      throw new Error(`Archive entry is compressed and cannot be imported: ${name}`);
    }

    if (localHeaderOffset + 30 > bytes.length || localHeaderOffset < 0) {
      throw new Error(`Archive entry has an invalid local header offset: ${name}`);
    }

    if (view.getUint32(localHeaderOffset, true) !== 0x04034b50) {
      throw new Error(`Archive entry has an invalid local header: ${name}`);
    }

    const localNameLength = view.getUint16(localHeaderOffset + 26, true);
    const localExtraLength = view.getUint16(localHeaderOffset + 28, true);
    const dataStart = localHeaderOffset + 30 + localNameLength + localExtraLength;

    if (dataStart + compressedSize > bytes.length) {
      throw new Error(`Archive entry is truncated: ${name}`);
    }

    const data = bytes.slice(dataStart, dataStart + compressedSize);

    if (crc32(data) !== expectedCrc) {
      throw new Error(`Archive entry failed its CRC-32 check: ${name}`);
    }

    files.set(name, data);
    centralDirectoryOffset += 46 + nameLength + extraLength + commentLength;
  }

  return files;
}

function createLocalHeader(name: Uint8Array, crc: number, size: number): Uint8Array {
  const header = new Uint8Array(30 + name.length);
  const view = new DataView(header.buffer);
  view.setUint32(0, 0x04034b50, true);
  view.setUint16(4, 20, true);
  view.setUint16(6, 0x0800, true);
  view.setUint16(8, 0, true);
  view.setUint16(10, 0, true);
  view.setUint16(12, 0, true);
  view.setUint32(14, crc, true);
  view.setUint32(18, size, true);
  view.setUint32(22, size, true);
  view.setUint16(26, name.length, true);
  header.set(name, 30);
  return header;
}

function createCentralDirectoryHeader(
  name: Uint8Array,
  crc: number,
  size: number,
  localHeaderOffset: number,
): Uint8Array {
  const header = new Uint8Array(46 + name.length);
  const view = new DataView(header.buffer);
  view.setUint32(0, 0x02014b50, true);
  view.setUint16(4, 20, true);
  view.setUint16(6, 20, true);
  view.setUint16(8, 0x0800, true);
  view.setUint16(10, 0, true);
  view.setUint16(12, 0, true);
  view.setUint16(14, 0, true);
  view.setUint32(16, crc, true);
  view.setUint32(20, size, true);
  view.setUint32(24, size, true);
  view.setUint16(28, name.length, true);
  view.setUint32(42, localHeaderOffset, true);
  header.set(name, 46);
  return header;
}

function createEndOfCentralDirectory(
  entryCount: number,
  centralDirectorySize: number,
  centralDirectoryOffset: number,
): Uint8Array {
  const header = new Uint8Array(22);
  const view = new DataView(header.buffer);
  view.setUint32(0, 0x06054b50, true);
  view.setUint16(8, entryCount, true);
  view.setUint16(10, entryCount, true);
  view.setUint32(12, centralDirectorySize, true);
  view.setUint32(16, centralDirectoryOffset, true);
  return header;
}

function findEndOfCentralDirectory(bytes: Uint8Array): number {
  for (let index = bytes.length - 22; index >= 0; index--) {
    if (
      bytes[index] === 0x50 &&
      bytes[index + 1] === 0x4b &&
      bytes[index + 2] === 0x05 &&
      bytes[index + 3] === 0x06
    ) {
      return index;
    }
  }

  throw new Error("Archive is not a valid ZIP file.");
}

function dataUrlToBytes(dataUrl: string): Uint8Array {
  const encoded = dataUrl.split(",", 2)[1] ?? "";
  return base64ToBytes(encoded);
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  for (const chunk of chunkBytes(bytes)) {
    binary += String.fromCharCode(...chunk);
  }
  return btoa(binary);
}

function base64ToBytes(value: string): Uint8Array {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);

  for (let index = 0; index < binary.length; index++) {
    bytes[index] = binary.charCodeAt(index);
  }

  return bytes;
}

function* chunkBytes(bytes: Uint8Array): Generator<Uint8Array> {
  for (let index = 0; index < bytes.length; index += 8192) {
    yield bytes.subarray(index, index + 8192);
  }
}

function toBlobPart(bytes: Uint8Array): ArrayBuffer {
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

function getAssetPath(asset: PlanAsset): string {
  return `assets/${asset.id}${getExtension(asset.mimeType)}`;
}

function getThumbnailAssetPath(asset: PlanAsset): string {
  return `assets/${asset.id}-thumb${getExtension(asset.thumbnailMimeType)}`;
}

function getExtension(mimeType: string): string {
  const extensions: Record<string, string> = {
    "image/gif": ".gif",
    "image/jpeg": ".jpg",
    "image/png": ".png",
    "image/webp": ".webp",
  };
  return extensions[mimeType] ?? "";
}

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;

  for (const byte of bytes) {
    crc = crc32Table[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  }

  return (crc ^ 0xffffffff) >>> 0;
}

const crc32Table = Array.from({ length: 256 }, (_, index) => {
  let value = index;
  for (let bit = 0; bit < 8; bit++) {
    value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
  }
  return value >>> 0;
});
