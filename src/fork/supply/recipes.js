// What the materials plan knows about the game: recipes and drops from minecraft-data, and the few tables it does
// not carry (furnace recipes, fuel values, what is found and not made). Nothing here touches the game or a file.

// least precious first: the plan makes the first tier that can do the job
const TIERS = ['wooden', 'stone', 'copper', 'iron', 'diamond', 'netherite', 'golden'];
export const WOODS = ['oak', 'spruce', 'birch', 'jungle', 'acacia', 'dark_oak', 'mangrove', 'cherry', 'pale_oak',
    'bamboo', 'crimson', 'warped'];
const NETHER_WOODS = new Set(['crimson', 'warped']);
const OVERWORLD_WOODS = WOODS.filter(wood => !NETHER_WOODS.has(wood) && wood !== 'bamboo');
const LOGS = OVERWORLD_WOODS.flatMap(wood => [`${wood}_log`, `${wood}_wood`, `stripped_${wood}_log`,
    `stripped_${wood}_wood`]);
const COLOURS = ['white', 'orange', 'magenta', 'light_blue', 'yellow', 'lime', 'pink', 'gray', 'light_gray', 'cyan',
    'purple', 'blue', 'brown', 'green', 'red', 'black'];

// output: the inputs a furnace turns into it. minecraft-data has no furnace recipes
const SMELTING = {
    iron_ingot: ['raw_iron', 'iron_ore', 'deepslate_iron_ore'],
    gold_ingot: ['raw_gold', 'gold_ore', 'deepslate_gold_ore'],
    copper_ingot: ['raw_copper', 'copper_ore', 'deepslate_copper_ore'],
    netherite_scrap: ['ancient_debris'],
    charcoal: LOGS,
    glass: ['sand', 'red_sand'],
    stone: ['cobblestone'],
    smooth_stone: ['stone'],
    deepslate: ['cobbled_deepslate'],
    smooth_sandstone: ['sandstone'],
    smooth_red_sandstone: ['red_sandstone'],
    smooth_quartz: ['quartz_block'],
    smooth_basalt: ['basalt'],
    cracked_stone_bricks: ['stone_bricks'],
    cracked_deepslate_bricks: ['deepslate_bricks'],
    cracked_deepslate_tiles: ['deepslate_tiles'],
    cracked_nether_bricks: ['nether_bricks'],
    cracked_polished_blackstone_bricks: ['polished_blackstone_bricks'],
    brick: ['clay_ball'],
    resin_brick: ['resin_clump'],
    nether_brick: ['netherrack'],
    terracotta: ['clay'],
    green_dye: ['cactus'],
    lime_dye: ['sea_pickle'],
    popped_chorus_fruit: ['chorus_fruit'],
    sponge: ['wet_sponge'],
    dried_kelp: ['kelp'],
    baked_potato: ['potato'],
    cooked_beef: ['beef'],
    cooked_porkchop: ['porkchop'],
    cooked_chicken: ['chicken'],
    cooked_mutton: ['mutton'],
    cooked_rabbit: ['rabbit'],
    cooked_cod: ['cod'],
    cooked_salmon: ['salmon'],
    ...Object.fromEntries(COLOURS.map(c => [`${c}_glazed_terracotta`, [`${c}_terracotta`]])),
};

// how many items one of these smelts. The same figures the smelting skill uses
const FUEL_RATES = { coal: 8, charcoal: 8, blaze_rod: 12, coal_block: 80 };
export function fuelRate(name) {
    if (FUEL_RATES[name]) return FUEL_RATES[name];
    const wood = speciesOf(name);
    return wood && !NETHER_WOODS.has(wood) && !name.endsWith('bamboo_block') ? 1.5 : 0;
}

// found in the world or on animals: a recipe for one of these only unpacks or converts what is already there
export const GATHERED = new Set(['coal', 'raw_iron', 'raw_gold', 'raw_copper', 'diamond', 'emerald', 'lapis_lazuli',
    'redstone', 'quartz', 'wheat', 'slime_ball', 'white_wool', 'leather', 'honey_bottle']);
// got in the world in ways the loot tables don't say (shearing, milking, filling)
const ALSO_FOUND = new Set(['white_wool', 'egg', 'brown_egg', 'blue_egg', 'honey_bottle', 'honeycomb', 'water_bucket',
    'lava_bucket', 'milk_bucket']);
export const FILLED = { water_bucket: 'bucket', lava_bucket: 'bucket', milk_bucket: 'bucket' };

const STONES = new Set(['stone', 'cobblestone', 'deepslate', 'cobbled_deepslate', 'granite', 'diorite', 'andesite',
    'tuff', 'blackstone', 'basalt', 'sandstone']);
const ORES = new Set(['raw_iron', 'raw_gold', 'raw_copper', 'coal', 'diamond', 'emerald', 'lapis_lazuli', 'redstone',
    'quartz', 'ancient_debris', 'amethyst_shard']);
const CROPS = new Set(['wheat', 'wheat_seeds', 'carrot', 'potato', 'beetroot', 'sugar_cane', 'melon_slice',
    'pumpkin', 'cactus', 'bamboo', 'kelp', 'nether_wart', 'cocoa_beans', 'sweet_berries']);

/** The kind of wood a log or planks is of, or null. */
export function speciesOf(name) {
    const found = /^(?:stripped_)?([a-z_]+?)_(?:log|wood|stem|hyphae|planks|block)$/.exec(name);
    return found && WOODS.includes(found[1]) ? found[1] : null;
}

/** The names an owner might use for where an item comes from, the item itself first. */
export function categoriesOf(name, { animals = false } = {}) {
    const wood = speciesOf(name);
    return [name, wood, wood && !name.endsWith('planks') && 'wood', wood && !name.endsWith('planks') && 'logs',
        STONES.has(name) && 'stone', ORES.has(name) && 'ore', ORES.has(name) && 'ores', CROPS.has(name) && 'crops',
        CROPS.has(name) && 'crop', animals && 'animals', animals && 'animal'].filter(Boolean);
}

const tier = (tool) => {
    const at = TIERS.indexOf(tool.split('_')[0]);
    return at < 0 ? TIERS.length : at;
};
export const byTier = (a, b) => tier(a) - tier(b) || (a < b ? -1 : a > b ? 1 : 0);

// what the usual choice is when nothing else decides: the lower, the more usual
export function usualRank(name) {
    const wood = speciesOf(name);
    if (wood) {
        const form = name.startsWith('stripped_') ? 2 : /_(wood|hyphae)$/.test(name) ? 1 : 0;
        return WOODS.indexOf(wood) * 3 + form;
    }
    const stone = ['cobblestone', 'cobbled_deepslate', 'blackstone'].indexOf(name);
    if (stone >= 0) return stone;
    if (['coal', 'white_wool', 'sugar_cane', 'egg'].includes(name)) return 0;
    return name === 'charcoal' ? 1 : ['honey_bottle', 'wither_rose'].includes(name) ? 3 : 2;
}

/**
 * The plan's view of a minecraft-data instance, as minecraftData('26.1') gives it. A test may pass any object with
 * the same methods instead.
 */
export function gameData(mcData) {
    const nameOf = (id) => mcData.items[typeof id === 'object' ? id?.id : id]?.name;
    const recipeCache = new Map();
    const craftable = (name) => !!mcData.recipes[mcData.itemsByName[name]?.id] || name in SMELTING;

    const craftingOf = (name) => (mcData.recipes[mcData.itemsByName[name]?.id] ?? []).map(recipe => {
        const slots = (recipe.inShape ? recipe.inShape.flat() : recipe.ingredients)
            .filter(slot => slot !== null && slot !== undefined).map(nameOf).filter(Boolean);
        const inputs = {};
        for (const input of slots) inputs[input] = (inputs[input] ?? 0) + 1;
        const table = recipe.inShape
            ? recipe.inShape.length > 2 || recipe.inShape.some(row => row.length > 2)
            : slots.length > 4;
        return { kind: 'craft', out: name, count: recipe.result.count, in: inputs, table };
    });

    // what digging or killing gives, silk touch aside
    const blockDrops = new Map();
    const silkOnly = new Set();
    for (const block of Object.values(mcData.blocksByName)) {
        if (block.diggable === false) continue;
        const loot = mcData.blockLoot?.[block.name]?.drops;
        const plain = loot ? loot.filter(drop => !drop.silkTouch).map(drop => drop.item)
            : (block.drops ?? []).map(nameOf);
        for (const drop of loot ?? []) if (drop.silkTouch) silkOnly.add(drop.item);
        for (const item of new Set(plain.filter(Boolean))) {
            if (!blockDrops.has(item)) blockDrops.set(item, []);
            blockDrops.get(item).push(block);
        }
    }
    const mobDrops = new Map();
    for (const { entity, drops } of Object.values(mcData.entityLoot ?? {})) {
        for (const { item } of drops) {
            if (!mobDrops.has(item)) mobDrops.set(item, []);
            if (!mobDrops.get(item).includes(entity)) mobDrops.get(item).push(entity);
        }
    }

    return {
        has: (name) => !!mcData.itemsByName[name],
        stackSize: (name) => mcData.itemsByName[name]?.stackSize ?? 64,
        durability: (name) => mcData.itemsByName[name]?.maxDurability ?? null,

        /** Every way to make an item, by hand or in a furnace: { kind, out, count, in: { item: n }, table }. */
        recipes(name) {
            if (!recipeCache.has(name)) {
                const smelted = (SMELTING[name] ?? []).filter(input => mcData.itemsByName[input])
                    .map(input => ({ kind: 'smelt', out: name, count: 1, in: { [input]: 1 }, table: false }));
                recipeCache.set(name, [...smelted, ...craftingOf(name)]);
            }
            return recipeCache.get(name);
        },

        smelted: (name) => name in SMELTING,

        /**
         * Where an item is found: { blocks, mobs, tools, silkOnly }, `tools` being what can harvest it if a tool
         * is needed at all. Null if it is not found in the world.
         */
        found(name) {
            let mobs = mobDrops.get(name) ?? [];
            let blocks = blockDrops.get(name) ?? [];
            // a crafted block gives back what someone put there, which is not a supply. The wheat crop shares its
            // name with an item that has a recipe, and is one
            const natural = blocks.filter(block => GATHERED.has(block.name)
                || !mcData.recipes[mcData.itemsByName[block.name]?.id]);
            blocks = craftable(name) || natural.length > 0 ? natural : blocks;
            // redstone wire and the like are also what someone put there: where there is an ore, that is the supply
            const ores = blocks.filter(block => block.name.endsWith('_ore'));
            if (ores.length > 0) {
                blocks = ores;
                // that a witch or a wither skeleton drops it too does not make the pickaxe needless
                mobs = [];
            }
            if (blocks.length === 0 && mobs.length === 0 && !ALSO_FOUND.has(name)) {
                return silkOnly.has(name) ? { silkOnly: true, blocks: [], mobs: [], tools: null } : null;
            }
            const free = mobs.length > 0 || ALSO_FOUND.has(name) || blocks.some(block => !block.harvestTools);
            const tools = free ? null
                : [...new Set(blocks.flatMap(block => Object.keys(block.harvestTools).map(Number).map(nameOf)))]
                    .filter(tool => tool && !/^(golden|netherite)_/.test(tool)).sort(byTier);
            return { silkOnly: false, blocks: blocks.map(block => block.name), mobs: [...mobs], tools };
        },
    };
}
