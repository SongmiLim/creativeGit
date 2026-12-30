import { readFileSync } from "node:fs";
import { StorageClient } from "@supabase/storage-js";
import { LIMITS } from "../server/store/assets";
import { createStore } from "../server/store/handler";
import { BUCKET, supabaseImages } from "../server/store/images";
import { postgresDatabase } from "../server/store/postgres";
import { installSamples } from "../server/store/samples";

const NAMES = ["DATABASE_URL", "SUPABASE_URL", "SUPABASE_SECRET_KEY", "OWNER_KEY"] as const;

/** Explains what is wrong without ever printing a value. */
function check(env: Record<string, string | undefined>) {
  const bad = NAMES.filter((name) => !env[name] || /YOUR-|PROJECT-ID|REGION\./.test(env[name]!));
  if (bad.length) throw new Error(`.env에 아직 채우지 않은 값이 있습니다: ${bad.join(", ")}`);
  if (!URL.canParse(env.DATABASE_URL!) || new URL(env.DATABASE_URL!).port !== "6543") {
    throw new Error("DATABASE_URL이 Transaction pooler 주소(포트 6543)가 아니거나, 비밀번호에 주소에 쓸 수 없는 기호가 있습니다.");
  }
  if (!/^https:\/\/[a-z0-9-]+\.supabase\.co\/?$/.test(env.SUPABASE_URL!)) throw new Error("SUPABASE_URL은 https://<프로젝트>.supabase.co 형식이어야 합니다.");
  if (env.SUPABASE_SECRET_KEY!.startsWith("sb_publishable_")) throw new Error("SUPABASE_SECRET_KEY에 공개용(publishable) 키가 들어 있습니다. sb_secret_으로 시작하는 키를 넣어 주세요.");
  if (!/^[A-Za-z0-9_-]{43}$/.test(env.OWNER_KEY!)) throw new Error("OWNER_KEY는 43자의 무작위 값이어야 합니다.");
  return env as Record<(typeof NAMES)[number], string>;
}

export async function setup(raw: Record<string, string | undefined>): Promise<void> {
  const env = check(raw);
  const db = postgresDatabase(env.DATABASE_URL);
  try {
    const created = await db.transaction(async (tx) => {
      const [row] = await tx.query("select to_regclass('public.creators') is not null as found");
      if (row!.found) return false;
      await tx.query(readFileSync("server/store/schema.sql", "utf8"));
      return true;
    });
    console.log(created ? "테이블을 만들었습니다." : "테이블이 이미 있습니다.");

    const base = `${env.SUPABASE_URL.replace(/\/+$/, "")}/storage/v1`;
    const storage = new StorageClient(base, { apikey: env.SUPABASE_SECRET_KEY, Authorization: `Bearer ${env.SUPABASE_SECRET_KEY}` });
    const options = { public: true, fileSizeLimit: LIMITS.image, allowedMimeTypes: ["image/png", "image/jpeg", "image/webp"] };
    const { data: buckets, error } = await storage.listBuckets();
    if (error) throw new Error(`이미지 저장소에 연결하지 못했습니다: ${error.message}`);
    const exists = buckets.some((b) => b.id === BUCKET);
    const result = exists ? await storage.updateBucket(BUCKET, options) : await storage.createBucket(BUCKET, options);
    if (result.error) throw new Error(`이미지 저장소를 준비하지 못했습니다: ${result.error.message}`);
    console.log(exists ? "이미지 저장소가 이미 있습니다." : "이미지 저장소를 만들었습니다.");

    const added = await installSamples(createStore({ db, images: supabaseImages(env.SUPABASE_URL, env.SUPABASE_SECRET_KEY), ownerKey: env.OWNER_KEY }));
    console.log(added.length ? `예시 프로젝트를 넣었습니다: ${added.join(", ")}` : "예시 프로젝트가 이미 있습니다.");
  } finally {
    await db.close();
  }
}
