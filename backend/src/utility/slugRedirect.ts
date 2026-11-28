import type { SlugEntity } from "../generated/prisma/client";
import { prisma } from "../lib/prisma";

type SlugRedirectClient = Pick<typeof prisma, "slugRedirect">;

// Call inside the same transaction that changes an entity's slug.
// - Old slug → this entity, so old links resolve.
// - Any redirect *from* the new slug is removed: that slug is live again
//   (e.g. renamed back), and a stale redirect must never shadow it.
// Chains need no rewriting: every redirect points at the entity id, not at
// another slug, so A→B→C leaves both A and B resolving to the same entity.
export const recordSlugChange = async (
    client: SlugRedirectClient,
    entityType: SlugEntity,
    targetId: string,
    oldSlug: string,
    newSlug: string,
) => {
    if (oldSlug === newSlug) {
        return;
    }

    await client.slugRedirect.deleteMany({ where: { entityType, oldSlug: newSlug } });
    await client.slugRedirect.upsert({
        where: { entityType_oldSlug: { entityType, oldSlug } },
        create: { entityType, oldSlug, targetId },
        update: { targetId },
    });
};

// The entity id an old slug now points to, or undefined.
export const resolveSlugRedirect = async (entityType: SlugEntity, slug: string) => {
    const redirect = await prisma.slugRedirect.findUnique({
        where: { entityType_oldSlug: { entityType, oldSlug: slug } },
        select: { targetId: true },
    });

    return redirect?.targetId;
};

// A slug may only change when the admin sends one explicitly. Renaming
// "Mug" to "Magic Mug" keeps /product/mug: changing URLs on every rename
// hurts SEO and breaks links already shared on Facebook/WhatsApp.
export const nextSlugSource = (requestedSlug: string | undefined, currentSlug: string) => (
    requestedSlug?.trim() || currentSlug
);
