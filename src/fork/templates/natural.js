// Which blocks occur by themselves, by name only. Everything not listed here and not air counts as built, so a block
// that is missing from the list is taken to be part of a build. To extend it, add the name to its group below, or a
// pattern for a family of names. The groups matter: they decide what is asked about and how.

const AIR = ['air', 'cave_air', 'void_air'];

const GROUPS = {
    // ground that things grow on
    soil: ['grass_block', 'dirt', 'rooted_dirt', 'podzol', 'mycelium', 'mud', 'moss_block', 'pale_moss_block',
        'crimson_nylium', 'warped_nylium', 'soul_sand', 'soul_soil'],
    // loose ground, which people also use for paths (a shovelled path is here too: it is a work on the ground)
    loose: ['sand', 'red_sand', 'gravel', 'coarse_dirt', 'clay', 'snow_block', 'powder_snow', 'dirt_path'],
    // stone and other solid material of the world, which people also build with
    rock: ['stone', 'granite', 'diorite', 'andesite', 'deepslate', 'tuff', 'calcite', 'dripstone_block', 'sandstone',
        'red_sandstone', 'terracotta', 'white_terracotta', 'orange_terracotta', 'yellow_terracotta', 'brown_terracotta',
        'red_terracotta', 'light_gray_terracotta', 'netherrack', 'basalt', 'smooth_basalt', 'blackstone', 'end_stone',
        'obsidian', 'bedrock', 'magma_block', 'amethyst_block', 'budding_amethyst', 'ice', 'packed_ice', 'blue_ice',
        'glowstone', 'shroomlight', 'nether_wart_block', 'warped_wart_block'],
    trunk: ['crimson_stem', 'warped_stem', 'mushroom_stem', 'mangrove_roots'],
    foliage: ['brown_mushroom_block', 'red_mushroom_block'],
    plant: ['short_grass', 'grass', 'tall_grass', 'fern', 'large_fern', 'dead_bush', 'short_dry_grass', 'tall_dry_grass',
        'bush', 'firefly_bush', 'dandelion', 'poppy', 'blue_orchid', 'allium', 'azure_bluet', 'red_tulip', 'orange_tulip',
        'white_tulip', 'pink_tulip', 'oxeye_daisy', 'cornflower', 'lily_of_the_valley', 'wither_rose', 'torchflower',
        'sunflower', 'lilac', 'rose_bush', 'peony', 'pitcher_plant', 'pink_petals', 'wildflowers', 'leaf_litter',
        'cactus_flower', 'closed_eyeblossom', 'open_eyeblossom', 'sugar_cane', 'cactus', 'bamboo', 'bamboo_sapling',
        'kelp', 'kelp_plant', 'seagrass', 'tall_seagrass', 'lily_pad', 'vine', 'glow_lichen', 'hanging_roots',
        'moss_carpet', 'pale_moss_carpet', 'pale_hanging_moss', 'azalea', 'flowering_azalea', 'brown_mushroom',
        'red_mushroom', 'crimson_fungus', 'warped_fungus', 'crimson_roots', 'warped_roots', 'nether_sprouts',
        'weeping_vines', 'weeping_vines_plant', 'twisting_vines', 'twisting_vines_plant', 'cave_vines',
        'cave_vines_plant', 'spore_blossom', 'big_dripleaf', 'big_dripleaf_stem', 'small_dripleaf', 'sweet_berry_bush',
        'pumpkin', 'melon', 'sea_pickle', 'bee_nest', 'snow', 'mangrove_propagule', 'pointed_dripstone'],
    // tilled ground and what is planted in it: someone made these, but they are not the building itself
    farm: ['farmland', 'wheat', 'carrots', 'potatoes', 'beetroots', 'pumpkin_stem', 'melon_stem', 'attached_pumpkin_stem',
        'attached_melon_stem', 'torchflower_crop', 'pitcher_crop', 'nether_wart'],
    liquid: ['water', 'lava', 'bubble_column'],
};

const PATTERNS = [
    [/_ore$|^infested_/, 'rock'],
    [/_coral(_block|_fan|_wall_fan)?$/, 'rock'],
    // stripped logs are made by hand, so they are left out
    [/^(?!stripped_)[a-z_]+_log$/, 'trunk'],
    [/_leaves$/, 'foliage'],
    [/_sapling$/, 'plant'],
];

// the undergrowth that is everywhere, so it is never worth a question
const AMBIENT = ['short_grass', 'grass', 'tall_grass', 'fern', 'large_fern', 'dead_bush', 'short_dry_grass',
    'tall_dry_grass', 'leaf_litter', 'snow', 'seagrass', 'tall_seagrass', 'kelp', 'kelp_plant', 'vine', 'glow_lichen'];

/** Materials that a path is made of. */
export const PATH_NAMES = ['dirt_path', 'gravel', 'coarse_dirt', 'sand', 'red_sand'];

const NATURE = new Map(Object.entries(GROUPS).flatMap(([group, names]) => names.map(name => [name, group])));

/** 'air', 'built', or the group of a block that occurs naturally. */
export function natureOf(name) {
    if (AIR.includes(name)) return 'air';
    return NATURE.get(name) ?? PATTERNS.find(([pattern]) => pattern.test(name))?.[1] ?? 'built';
}

export const isAmbient = (name) => AMBIENT.includes(name);

// rocks that lie mixed together underground
const MIXED_ROCK = /^(stone|granite|diorite|andesite|tuff|deepslate)$|_ore$|^infested_/;

/** What counts as the same ground: soils as one, and the mixed underground rocks as one. */
export function groundFamily(name) {
    if (natureOf(name) === 'soil') return 'soil';
    return MIXED_ROCK.test(name) ? 'stone' : name;
}
