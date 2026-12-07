import {
  CreateBucketCommand,
  DeleteObjectCommand,
  GetObjectCommand,
  HeadBucketCommand,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";
import { createReadStream } from "node:fs";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { dirname, resolve, sep } from "node:path";
import { Readable } from "node:stream";

export interface AttachmentStorage {
  put(objectKey: string, body: Buffer, contentType: string): Promise<void>;
  get(objectKey: string): Promise<Readable>;
  delete(objectKey: string): Promise<void>;
}

class LocalAttachmentStorage implements AttachmentStorage {
  private readonly root: string;

  constructor() {
    this.root = process.env.ATTACHMENT_STORAGE_ROOT
      ? resolve(process.env.ATTACHMENT_STORAGE_ROOT)
      : resolve(process.cwd(), "storage", "attachments");
  }

  private resolveKey(objectKey: string): string {
    const path = resolve(this.root, objectKey);
    if (path !== this.root && !path.startsWith(`${this.root}${sep}`)) {
      throw new Error("Invalid attachment object key.");
    }
    return path;
  }

  async put(objectKey: string, body: Buffer): Promise<void> {
    const path = this.resolveKey(objectKey);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, body);
  }

  async get(objectKey: string): Promise<Readable> {
    return createReadStream(this.resolveKey(objectKey));
  }

  async delete(objectKey: string): Promise<void> {
    await rm(this.resolveKey(objectKey), { force: true });
  }
}

class S3AttachmentStorage implements AttachmentStorage {
  private clientInstance: S3Client | undefined;
  private bucketEnsured: Promise<void> | undefined;
  private readonly bucket: string;

  constructor() {
    this.bucket = process.env.ATTACHMENT_S3_BUCKET ?? "worksphere-attachments";
  }

  private client(): S3Client {
    this.clientInstance ??= new S3Client({
      region: process.env.ATTACHMENT_S3_REGION ?? "us-east-1",
      endpoint: process.env.ATTACHMENT_S3_ENDPOINT,
      forcePathStyle: true,
      credentials: {
        accessKeyId:
          process.env.ATTACHMENT_S3_ACCESS_KEY_ID ??
          process.env.MINIO_ROOT_USER ??
          "worksphere",
        secretAccessKey:
          process.env.ATTACHMENT_S3_SECRET_ACCESS_KEY ??
          process.env.MINIO_ROOT_PASSWORD ??
          "worksphere_local_secret",
      },
    });
    return this.clientInstance;
  }

  private ensureBucket(): Promise<void> {
    this.bucketEnsured ??= (async () => {
      try {
        await this.client().send(
          new HeadBucketCommand({ Bucket: this.bucket }),
        );
      } catch (cause) {
        const error = cause as {
          name?: string;
          $metadata?: { httpStatusCode?: number };
        };
        if (
          error.name === "NotFound" ||
          error.name === "NoSuchBucket" ||
          error.$metadata?.httpStatusCode === 404
        ) {
          await this.client().send(
            new CreateBucketCommand({ Bucket: this.bucket }),
          );
          return;
        }
        throw cause;
      }
    })();
    return this.bucketEnsured;
  }

  async put(
    objectKey: string,
    body: Buffer,
    contentType: string,
  ): Promise<void> {
    await this.ensureBucket();
    await this.client().send(
      new PutObjectCommand({
        Bucket: this.bucket,
        Key: objectKey,
        Body: body,
        ContentType: contentType,
      }),
    );
  }

  async get(objectKey: string): Promise<Readable> {
    await this.ensureBucket();
    const response = await this.client().send(
      new GetObjectCommand({ Bucket: this.bucket, Key: objectKey }),
    );
    if (!response.Body) throw new Error("Attachment object was empty.");
    const bytes = await response.Body.transformToByteArray();
    return Readable.from(Buffer.from(bytes));
  }

  async delete(objectKey: string): Promise<void> {
    await this.client().send(
      new DeleteObjectCommand({ Bucket: this.bucket, Key: objectKey }),
    );
  }
}

let localStorageProvider: AttachmentStorage | undefined;
let s3StorageProvider: AttachmentStorage | undefined;

export function getAttachmentStorage(): AttachmentStorage {
  const driver = (
    process.env.ATTACHMENT_STORAGE_DRIVER ?? "local"
  ).toLowerCase();
  if (driver === "s3") {
    s3StorageProvider ??= new S3AttachmentStorage();
    return s3StorageProvider;
  }
  localStorageProvider ??= new LocalAttachmentStorage();
  return localStorageProvider;
}
