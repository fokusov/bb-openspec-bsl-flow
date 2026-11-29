import { z } from "zod";

export const archiveNameSchema = z.string().max(250).regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/).refine((name) => name !== "archive");
export const archiveIdSchema = z.string().regex(/^archive\/\d{4}-\d{2}-\d{2}-[a-zA-Z0-9._-]+$/);
export const archiveLinkSchema = z.object({
  origin: archiveNameSchema, changeId: archiveIdSchema,
  environmentId: z.string(), storeId: z.string().nullable(),
});

export function linkedArchive(binding: { changeId: string; environmentId: string; storeId?: string | null }, value: unknown) {
  const link = archiveLinkSchema.safeParse(value);
  if (link.success && link.data.origin === binding.changeId && link.data.environmentId === binding.environmentId &&
      link.data.storeId === (binding.storeId ?? null)) return link.data.changeId;
}
export const archivePreviewSchema = z.object({ pending: z.number().int().nonnegative() });
export const archiveResultSchema = z.object({
  changeId: archiveIdSchema,
  warnings: z.array(z.string()),
});
