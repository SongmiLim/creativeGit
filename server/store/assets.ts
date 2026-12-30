// Images: who may upload how much, and checking what arrived.
import { createHash } from "node:crypto";
import { type Database, find, insert, now, refuse, type Tx, update } from "./db.js";
import type { ImageStore } from "./images.js";
import { creatorId, editProject, type Visitor } from "./repository.js";

const MB = 1024 * 1024;
export const LIMITS = {
  image: 10 * MB,
  thumb: 0.5 * MB,
  pixels: 50_000_000,
  visitor: 50 * MB, // per visitor
  visitors: 650 * MB, // all visitors together, so the owner always has room
  total: 950 * MB, // Supabase's free plan stores 1 GB
};

export type AssetInfo = { id: string; mime: string; width: number; height: number; bytes: number; thumbBytes: number };
export type Upload = { original: string; thumb: string } | null; // null: already stored
export type AssetRow = AssetInfo & { projectId: string; stored: boolean };

const MAX_UNFINISHED = 10; // uploads per visitor
const UNFINISHED_MS = 60 * 60 * 1000;

// Browsers can only write to incoming/. The server checks a file there and stores the checked bytes
// itself, so an upload address that is still valid can never replace a published image.
const incoming = (path: string) => `incoming/${path}`;
export const pathsOf = (projectId: string, id: string) => [`${projectId}/${id}`, `${projectId}/${id}-thumb`] as const;

/** The real format, from the file's first bytes. */
export function sniffMime(head: Uint8Array): string | null {
  const text = String.fromCharCode(...head.slice(0, 12));
  if (text.startsWith("\x89PNG\r\n\x1a\n")) return "image/png";
  if (text.startsWith("\xff\xd8\xff")) return "image/jpeg";
  if (text.startsWith("RIFF") && text.slice(8) === "WEBP") return "image/webp";
  return null;
}

export async function checkRoom(tx: Tx, who: Visitor, creator: string, extra: number): Promise<void> {
  await tx.query("select pg_advisory_xact_lock(2)"); // uploads are counted one at a time
  const [used] = (await tx.query(
    `select coalesce(sum(a.bytes + a.thumb_bytes) filter (where p.creator_id = $1), 0)::float8 as mine,
       coalesce(sum(a.bytes + a.thumb_bytes) filter (where not c.is_owner), 0)::float8 as visitors,
       coalesce(sum(a.bytes + a.thumb_bytes), 0)::float8 as total
     from assets a join projects p on p.id = a.project_id join creators c on c.id = p.creator_id`,
    [creator],
  )) as [{ mine: number; visitors: number; total: number }];
  if (!who.isOwner && used.mine + extra > LIMITS.visitor) {
    throw refuse("storage_full", `한 사람이 저장할 수 있는 ${LIMITS.visitor / MB}MB를 모두 썼습니다. 안 쓰는 프로젝트를 지워 주세요.`);
  }
  if (used.total + extra > LIMITS.total || (!who.isOwner && used.visitors + extra > LIMITS.visitors)) {
    throw refuse("storage_full", "이 사이트의 저장 공간이 가득 찼습니다.");
  }
}

export class Assets {
  constructor(private db: Database, private images: ImageStore) {}

  /** Reserves room for an image and says where to upload it. */
  async begin(who: Visitor, projectId: string, asset: AssetInfo): Promise<Upload> {
    if (asset.bytes > LIMITS.image) throw refuse("file_too_large", `Images can be up to ${LIMITS.image / MB} MB.`, 413);
    if (asset.thumbBytes > LIMITS.thumb || asset.width * asset.height > LIMITS.pixels) throw refuse("image_too_large", "The image is too large.", 413);
    await this.clearUnfinished(who);
    const stored = await this.db.transaction(async (tx) => {
      const project = await editProject(tx, who, projectId);
      const [known] = await find<AssetRow>(tx, "assets", { projectId, id: asset.id });
      if (known?.stored) return true;
      await checkRoom(tx, who, project.creatorId, asset.bytes + asset.thumbBytes - (known ? known.bytes + known.thumbBytes : 0));
      if (!known && (await this.unfinished(tx, project.creatorId)).length >= MAX_UNFINISHED) {
        throw refuse("too_many", "끝나지 않은 업로드가 너무 많습니다. 잠시 후 다시 시도해 주세요.", 429);
      }
      const { id, mime, width, height, bytes, thumbBytes } = asset;
      if (known) await update(tx, "assets", { projectId, id }, { mime, width, height, bytes, thumbBytes });
      else await insert(tx, "assets", { projectId, id, mime, width, height, bytes, thumbBytes, createdAt: now() });
      return false;
    });
    if (stored) return null;
    const [original, thumb] = pathsOf(projectId, asset.id);
    return { original: await this.images.uploadUrl(incoming(original)), thumb: await this.images.uploadUrl(incoming(thumb)) };
  }

  private unfinished(tx: Tx, creator: string) {
    return tx.query(
      `select a.project_id as "projectId", a.id, a.created_at as "createdAt" from assets a join projects p on p.id = a.project_id
       where not a.stored and p.creator_id = $1`,
      [creator],
    ) as Promise<{ projectId: string; id: string; createdAt: Date }[]>;
  }

  /** Gives back the room of this visitor's uploads that never arrived. */
  private async clearUnfinished(who: Visitor): Promise<void> {
    const old = await this.db.transaction(async (tx) => {
      const me = await creatorId(tx, who);
      const rows = me ? await this.unfinished(tx, me) : [];
      const expired = rows.filter((a) => Date.now() - a.createdAt.getTime() > UNFINISHED_MS);
      for (const { projectId, id } of expired) await tx.query("delete from assets where project_id = $1 and id = $2 and not stored", [projectId, id]);
      return expired;
    });
    if (old.length) await this.images.remove(old.flatMap((a) => pathsOf(a.projectId, a.id).map(incoming))).catch(() => {});
  }

  /** Accepts an upload only if the stored files are exactly what was announced. */
  async finish(who: Visitor, projectId: string, id: string): Promise<void> {
    const asset = await this.db.transaction(async (tx) => {
      await editProject(tx, who, projectId);
      return (await find<AssetRow>(tx, "assets", { projectId, id }))[0];
    });
    if (asset?.stored) return;
    const paths = pathsOf(projectId, id);
    const [original, thumb] = asset ? await Promise.all(paths.map((path) => this.images.read(incoming(path)))) : [];
    const sound =
      asset && original && thumb &&
      original.length === asset.bytes && thumb.length === asset.thumbBytes &&
      createHash("sha256").update(original).digest("hex") === id &&
      sniffMime(original) === asset.mime && sniffMime(thumb) !== null;
    if (!sound) {
      throw refuse("upload_failed", "이미지를 올리지 못했습니다. 다시 시도해 주세요.", 400);
    }
    await this.images.write(paths[0], original, asset.mime);
    await this.images.write(paths[1], thumb, sniffMime(thumb)!);
    await this.db.transaction((tx) => update(tx, "assets", { projectId, id }, { stored: true }));
    await this.images.remove(paths.map(incoming)).catch(() => {}); // only a leftover
  }

  /** Removes a project with its images. The only way a commit ever disappears. */
  async deleteProject(who: Visitor, projectId: string): Promise<void> {
    const paths = await this.db.transaction(async (tx) => {
      if (!who.isOwner) await editProject(tx, who, projectId);
      return (await find(tx, "assets", { projectId })).flatMap((a) => pathsOf(projectId, a.id).flatMap((path) => (a.stored ? [path] : [path, incoming(path)])));
    });
    await this.images.remove(paths); // first, so a failure can be repeated
    await this.db.transaction(async (tx) => {
      await tx.query("select set_config('creative_git.deleting_project', $1, true)", [projectId]);
      await tx.query("delete from projects where id = $1", [projectId]);
    });
  }
}
