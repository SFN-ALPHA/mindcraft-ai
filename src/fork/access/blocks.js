// What a guest may have the bot collect: what the world grows or is made of, not what is placed to build with.
// A name no pattern matches is refused, so a block a new version adds is too.

const WOODS = 'oak|spruce|birch|jungle|acacia|cherry|dark_oak|pale_oak|mangrove';

const NATURAL = [
    // trees, their leaves and roots, and the huge fungi
    new RegExp(`^(${WOODS})_log$`),
    /^(crimson_stem|warped_stem|mangrove_roots|muddy_mangrove_roots|mushroom_stem|brown_mushroom_block|red_mushroom_block)$/,
    /_leaves$/,
    // stone and the ground
    /^(stone|deepslate|granite|diorite|andesite|tuff|calcite|dripstone_block|basalt|blackstone|netherrack|end_stone)$/,
    /^(dirt|coarse_dirt|rooted_dirt|grass_block|podzol|mycelium|mud|clay|gravel|sand|red_sand|soul_sand|soul_soil)$/,
    // ores
    /_ore$/,
    /^ancient_debris$/,
    // crops
    /^(wheat|carrots|potatoes|beetroots|nether_wart|cocoa|sugar_cane|cactus|pumpkin|melon|bamboo|kelp|kelp_plant|sweet_berry_bush)$/,
    // wild plants
    /^(short_grass|tall_grass|short_dry_grass|tall_dry_grass|fern|large_fern|dead_bush|bush|seagrass|tall_seagrass|vine|lily_pad)$/,
    /^(dandelion|poppy|blue_orchid|allium|azure_bluet|red_tulip|orange_tulip|white_tulip|pink_tulip|oxeye_daisy|cornflower)$/,
    /^(lily_of_the_valley|torchflower|pitcher_plant|sunflower|lilac|rose_bush|peony|pink_petals|wildflowers|leaf_litter|cactus_flower)$/,
    /^(brown_mushroom|red_mushroom|crimson_fungus|warped_fungus|crimson_roots|warped_roots|nether_sprouts|weeping_vines|twisting_vines)$/,
    // snow and ice
    /^(snow|snow_block|powder_snow|ice|packed_ice|blue_ice)$/,
];

export const isNatural = (name) => NATURAL.some(pattern => pattern.test(String(name)));
