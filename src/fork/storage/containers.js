// Which blocks are chests and barrels. One definition for the commands, the skills and the chest room, so that a new
// kind of chest is not known in one of them and refused in another. No game in it.

/** What they are all called, for a refusal: "... is stone, not a chest or barrel". */
export const CONTAINER_WORDS = 'a chest or barrel';

// copper_chest and its exposed, weathered, oxidized and waxed forms
const isCopperChest = (name) => name === 'copper_chest' || name.endsWith('_copper_chest');

/** Whether a block can be half of a double chest. */
export const pairs = (name) => name === 'chest' || name === 'trapped_chest' || isCopperChest(name);

/** Whether a block is a chest or a barrel. */
export const isChestLike = (name) => name === 'barrel' || pairs(name);

/**
 * Whether two blocks are of the kind that make one double chest. Copper chests do however far each has oxidized,
 * so their names need not be the same.
 */
export const joins = (a, b) => pairs(a) && (a === b || (isCopperChest(a) && isCopperChest(b)));
