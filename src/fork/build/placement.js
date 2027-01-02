// How a wanted block state is reached by hand: which neighbour to click, on which face, where on that face, which
// way to look and what to hold. The server makes the state from those alone. Pure: the world is only seen through an
// around(dx, dy, dz) function, relative to the cell asked about, which returns { name, properties, solid, full } or
// null for air. See docs/design/building.md.

import { IGNORED_PROPERTIES, formatEntry, materialsFor, parseEntry } from '../templates/template.js';

const PI = Math.PI;
// mineflayer's yaw: 0 looks north, and it grows turning left
export const YAW = { north: 0, west: PI / 2, south: PI, east: -PI / 2 };
const STEP = { north: [0, 0, -1], south: [0, 0, 1], west: [-1, 0, 0], east: [1, 0, 0], up: [0, 1, 0], down: [0, -1, 0] };
const OPPOSITE = { north: 'south', south: 'north', west: 'east', east: 'west', up: 'down', down: 'up' };
const LEFT_OF = { north: 'west', west: 'south', south: 'east', east: 'north' };
const SIDES = ['north', 'south', 'west', 'east'];
// neighbours in the order a plain block tries them: the floor first
const ANY = ['down', ...SIDES, 'up'];

const AIR = /^(air|cave_air|void_air)$/;
// a block put into one of these takes its place, so they can not be clicked to put a block beside them
const REPLACEABLE = /^(air|cave_air|void_air|water|lava|fire|soul_fire|short_grass|tall_grass|short_dry_grass|tall_dry_grass|fern|large_fern|dead_bush|bush|seagrass|tall_seagrass|snow|vine|glow_lichen|leaf_litter|light)$/;
// a right click on these opens or works them, unless the bot is sneaking
const INTERACTIVE = /(_door|_trapdoor|_fence_gate|_button|_bed|_sign|chest|shulker_box|anvil|furnace|_shelf)$|^(lever|barrel|smoker|crafting_table|crafter|brewing_stand|enchanting_table|grindstone|loom|cartography_table|smithing_table|stonecutter|beacon|hopper|dispenser|dropper|repeater|comparator|daylight_detector|note_block|lectern|jukebox|bell|cake)$/;
const UNSUPPORTED = /(_sign|_banner|_head|_skull|rail|_coral|_coral_fan|vines|_vines_plant)$|^(air|cave_air|void_air|water|lava|fire|soul_fire|bubble_column|bell|vine|glow_lichen|sculk_vein|resin_clump|scaffolding|redstone_wire|tripwire|tripwire_hook|cocoa|wheat|carrots|potatoes|beetroots|torchflower_crop|pitcher_crop|nether_wart|sweet_berry_bush|melon_stem|pumpkin_stem|attached_melon_stem|attached_pumpkin_stem|potted_\w+|nether_portal|end_portal|end_gateway|moving_piston|farmland|dirt_path|kelp_plant|pointed_dripstone|big_dripleaf_stem|frogspawn|lily_pad|light)$/;
// these fall, so they need something under them
export const FALLS = /^(sand|red_sand|suspicious_sand|suspicious_gravel|gravel|dragon_egg)$|_concrete_powder$|anvil$/;
export const NEEDS_FLOOR = /(_carpet|_pressure_plate)$|^snow$/;
const TALL_PLANT = /^(sunflower|lilac|rose_bush|peony)$/;

// what a block takes from its neighbours or from use: never steered, and not compared
const DERIVED = [
    [/_stairs$/, ['shape']],
    [/chest$/, ['type']],
    [/(_fence|_pane|_wall|_bars)$/, ['north', 'south', 'east', 'west', 'up']],
    [/^(grass_block|podzol|mycelium)$/, ['snowy']],
    [/_fence_gate$/, ['in_wall']],
    [/^note_block$/, ['note', 'instrument']],
    [/^hopper$/, ['enabled']],
    [/campfire$/, ['signal_fire']],
    [/^lectern$/, ['has_book']],
    [/^jukebox$/, ['has_record']],
    [/^creaking_heart$/, ['creaking_heart_state', 'natural']],
    [/_sapling$/, ['stage']],
];
// set by using or stacking the block after it stands: only the value it has when new can be had
const AS_NEW = { delay: 1, mode: 'compare', candles: 1, layers: 1, pickles: 1, eggs: 1, bites: 0, charges: 0, eye: false, inverted: false };

// the facing of these is the side of the cell that is turned to whoever places them
const FACES_PLACER = /(furnace|smoker|chest|glazed_terracotta)$|^(lectern|stonecutter|loom|carved_pumpkin|jack_o_lantern|end_portal_frame|beehive|bee_nest|repeater|comparator|chiseled_bookshelf)$/;
// and of these it is the way whoever places them is looking
const FACES_AWAY = /(campfire|_fence_gate)$|^decorated_pot$/;
// the same in six directions: these follow the pitch as well
const LOOKS_BACK = /^(barrel|dispenser|dropper|piston|sticky_piston)$/;
// these point out of the face they are put on
const ON_FACE = /(shulker_box|lightning_rod|amethyst_bud)$|^(end_rod|amethyst_cluster)$/;

const refuse = (reason) => ({ ok: false, reason });
const notYet = (name) => refuse(`I can not place ${name} exactly yet`);
const list = (items) => items.length > 1 ? `${items.slice(0, -1).join(', ')} or ${items.at(-1)}` : items[0];

export const isReplaceable = (name) => !name || REPLACEABLE.test(name);
const derivedOf = (name) => DERIVED.flatMap(([pattern, properties]) => pattern.test(name) ? properties : []);

/** The properties of a block that placing it decides, out of all it has. */
export function stateOf(name, properties = {}) {
    const skip = [...IGNORED_PROPERTIES, ...derivedOf(name)];
    return Object.fromEntries(Object.entries(properties).filter(([key]) => !skip.includes(key)));
}

/** Whether a block that stands ({ name, properties }) is the wanted one. Only what was asked for is compared. */
export function isWanted(wanted, found) {
    if (!found || found.name !== wanted.name) return false;
    return Object.entries(stateOf(wanted.name, wanted.properties))
        .every(([key, value]) => String(found.properties?.[key]) === String(value));
}

export const describe = (name, properties) => formatEntry(name, stateOf(name, properties));

// a point on the face of the reference cell that looks at the target. y is the height on a side face
function cursorOn(face, { x = 0.5, y = 0.5, z = 0.5 } = {}) {
    const [fx, fy, fz] = STEP[face];
    return [fx ? 0.5 + fx / 2 : x, fy ? 0.5 + fy / 2 : y, fz ? 0.5 + fz / 2 : z];
}

// clicking the neighbour that lies `side` of the target, on its face towards the target
function click(side, { y, x, z, yaw = null, pitch = null } = {}) {
    const face = OPPOSITE[side];
    return { side, ref: STEP[side], face: STEP[face], cursor: cursorOn(face, { x, y, z }), yaw, pitch };
}

const clicks = (sides, options) => sides.map(side => click(side, options));

// slab rule: a slab that is clicked on the right part grows into a double one, and nothing reaches the target
function mergesInto(reference, item, way) {
    if (reference?.name !== item || !item.endsWith('_slab')) return false;
    const { type } = reference.properties ?? {};
    if (type === 'double') return false;
    const [, fy] = way.face;
    const upper = way.cursor[1] > 0.5;
    return type === 'bottom' ? fy > 0 || (fy === 0 && upper) : fy < 0 || (fy === 0 && !upper);
}

/**
 * Door rule: facing is where the placer looks. The hinge is decided by what stands beside the door first, and only
 * between equals by which half of the floor cell is clicked.
 * @returns {'left'|'right'|null} the hinge the neighbours force, or null when the click decides.
 */
function forcedHinge(around, facing) {
    const [lx, , lz] = STEP[LEFT_OF[facing]];
    const cells = (sign) => [0, 1].map(dy => around(sign * lx, dy, sign * lz));
    const [left, right] = [cells(1), cells(-1)];
    const weight = right.filter(cell => cell?.full).length - left.filter(cell => cell?.full).length;
    const isDoor = ([lower]) => !!lower?.name.endsWith('_door') && lower.properties?.half === 'lower';
    const [door_left, door_right] = [isDoor(left), isDoor(right)];
    if ((door_left && !door_right) || weight > 0) return 'right';
    if ((door_right && !door_left) || weight < 0) return 'left';
    return null;
}

/**
 * The ways to place a block, best first.
 * @param {string|{name: string, properties: object}} entry - like 'oak_stairs[facing=east,half=bottom]'.
 * @param {(dx: number, dy: number, dz: number) => object|null} around - what stands around the cell asked about.
 * @param {object} [options]
 * @param {boolean} [options.replacing] - what stands in the cells to be filled will be dug out first.
 * @returns {{ok: false, reason: string} | {ok: true, wanted: {name: string, properties: object}, item: string,
 * count: number, offset: number[], fills: number[][], merge: boolean, ways: object[]}}
 * offset leads from the cell asked about to the one that is clicked into (the lower half of a door, the foot of a
 * bed); fills and each way's ref are relative to that one. A way is { side, ref, face, cursor, yaw, pitch, sneak },
 * with yaw and pitch null where they do not matter. merge: a double slab goes in as two, so place, then ask again.
 */
export function placementFor(entry, around, { replacing = false } = {}) {
    const parsed = typeof entry === 'string' ? parseEntry(entry) : entry;
    if (!parsed) return refuse(`"${entry}" is not a block with its state, like oak_stairs[facing=east,half=bottom]`);
    const { name } = parsed;
    if (UNSUPPORTED.test(name)) return notYet(name);
    const asked = { ...parsed.properties };

    const is_door = name.endsWith('_door');
    const is_bed = name.endsWith('_bed');
    const is_tall = TALL_PLANT.test(name);
    const is_slab = name.endsWith('_slab');
    const is_torch = /(^|_)torch$/.test(name);

    // both halves belong to one placement, made into the lower half of a door or the foot of a bed
    let offset = [0, 0, 0];
    if ((is_door || is_tall) && asked.half === 'upper') {
        offset = STEP.down;
        asked.half = 'lower';
    }
    if (is_bed && asked.part === 'head') {
        if (!STEP[asked.facing]) return refuse(`the head of a ${name} needs its facing`);
        offset = STEP[OPPOSITE[asked.facing]];
        asked.part = 'foot';
    }
    const at = (dx, dy, dz) => {
        const block = around(dx + offset[0], dy + offset[1], dz + offset[2]);
        return block && !AIR.test(block.name) ? block : null;
    };
    const free = (side) => replacing || isReplaceable(at(...STEP[side])?.name);

    // what this block's placement steers; a property outside it that is not left to the world means I do not know it
    const steered = [];
    const facing = asked.facing;
    const half = asked.half;
    let ways = null;
    let fills = [[0, 0, 0]];
    let merge = false;
    let count = 1;
    const takes = (key, allowed) => {
        steered.push(key);
        return asked[key] === undefined || allowed.includes(String(asked[key]));
    };

    if (name.endsWith('_stairs') || name.endsWith('_trapdoor') || is_slab) {
        // stair, slab, trapdoor rule: the underside gives the top half, a top face the bottom half, and on a side
        // face the height of the click decides
        const level = is_slab ? 'type' : 'half';
        const halves = asked[level] === 'double' ? ['bottom'] : asked[level] ? [asked[level]] : ['bottom', 'top'];
        if (!takes(level, is_slab ? ['top', 'bottom', 'double'] : ['top', 'bottom'])) return notYet(formatEntry(name, asked));
        if (!is_slab && !takes('facing', SIDES)) return notYet(formatEntry(name, asked));
        const flat = (lower, yaw) => click(lower ? 'down' : 'up', { yaw });
        if (name.endsWith('_stairs')) {
            // facing is where the placer looks, whatever is clicked
            const yaw = facing ? YAW[facing] : null;
            ways = halves.flatMap(h => [flat(h === 'bottom', yaw),
                ...clicks(SIDES, { y: h === 'top' ? 0.8 : 0.2, yaw })]);
        } else if (is_slab) {
            ways = halves.flatMap(h => [flat(h === 'bottom'), ...clicks(SIDES, { y: h === 'top' ? 0.8 : 0.2 })]);
        } else {
            // trapdoor: on a side face it faces out of that face; on a floor or ceiling it faces the placer
            const sides = facing ? [OPPOSITE[facing]] : SIDES;
            const yaw = facing ? YAW[OPPOSITE[facing]] : null;
            ways = halves.flatMap(h => [...clicks(sides, { y: h === 'top' ? 0.8 : 0.2 }), flat(h === 'bottom', yaw)]);
        }
        if (asked[level] === 'double') {
            count = 2;
            merge = true;
            const here = at(0, 0, 0);
            // a second slab clicked onto the free face of the first makes it double
            if (!replacing && here?.name === name && here.properties?.type !== 'double') {
                const face = here.properties.type === 'top' ? 'down' : 'up';
                ways = [{ side: 'here', ref: [0, 0, 0], face: STEP[face], cursor: [0.5, 0.5, 0.5], yaw: null, pitch: null }];
                count = 1;
            }
        }
    } else if (asked.axis !== undefined) {
        // pillar rule: the axis is that of the face clicked
        if (!takes('axis', ['x', 'y', 'z'])) return notYet(formatEntry(name, asked));
        ways = clicks({ x: ['west', 'east'], y: ['down', 'up'], z: ['north', 'south'] }[asked.axis]);
    } else if (is_door) {
        if (!takes('facing', SIDES) || !takes('hinge', ['left', 'right']) || !takes('half', ['lower'])) return notYet(formatEntry(name, asked));
        if (!at(0, -1, 0)?.solid) return refuse('nothing to place it against; it needs a block below');
        if (!free('up')) return refuse('the cell above it is taken, and a door is two blocks high');
        fills = [[0, 0, 0], [0, 1, 0]];
        const turns = facing ? [facing] : SIDES;
        ways = [];
        for (const turn of turns) {
            const forced = forcedHinge(at, turn);
            if (asked.hinge && forced && forced !== asked.hinge) continue;
            // left is the half of the floor cell on the placer's left
            const [lx, , lz] = STEP[asked.hinge === 'right' ? OPPOSITE[LEFT_OF[turn]] : LEFT_OF[turn]];
            ways.push(click('down', { x: 0.5 + lx * 0.3, z: 0.5 + lz * 0.3, yaw: YAW[turn] }));
        }
        if (ways.length === 0) {
            return refuse(`the hinge would come out ${asked.hinge === 'left' ? 'right' : 'left'}: the blocks or the door beside it decide it, and a click can not`);
        }
    } else if (is_bed) {
        // bed rule: the head goes where the placer looks
        if (!takes('facing', SIDES) || !takes('part', ['foot'])) return notYet(formatEntry(name, asked));
        const turns = (facing ? [facing] : SIDES).filter(free);
        if (turns.length === 0) return refuse('there is no room for the head of the bed');
        fills = [[0, 0, 0], ...(facing ? [STEP[facing]] : [])];
        ways = turns.flatMap(turn => clicks(ANY, { yaw: YAW[turn] }));
    } else if (is_tall) {
        if (!takes('half', ['lower'])) return notYet(formatEntry(name, asked));
        if (!at(0, -1, 0)?.solid) return refuse('nothing to place it against; it needs a block below');
        if (!free('up')) return refuse('the cell above it is taken, and this plant is two blocks high');
        fills = [[0, 0, 0], [0, 1, 0]];
        ways = [click('down')];
    } else if (is_torch && name.endsWith('wall_torch')) {
        // wall torch, ladder rule: it points out of the wall that is clicked
        if (!takes('facing', SIDES)) return notYet(formatEntry(name, asked));
        ways = clicks(facing ? [OPPOSITE[facing]] : SIDES);
    } else if (is_torch) {
        ways = [click('down')];
    } else if (name === 'ladder') {
        if (!takes('facing', SIDES)) return notYet(formatEntry(name, asked));
        ways = clicks(facing ? [OPPOSITE[facing]] : SIDES);
    } else if (name.endsWith('lantern') && name !== 'sea_lantern' && name !== 'jack_o_lantern') {
        // lantern rule: clicked on a ceiling it hangs, on a floor it stands
        if (!takes('hanging', ['true', 'false'])) return notYet(formatEntry(name, asked));
        const hanging = asked.hanging === undefined ? null : String(asked.hanging) === 'true';
        ways = hanging === null ? [click('down'), click('up')] : [click(hanging ? 'up' : 'down')];
    } else if (name.endsWith('_button') || name === 'lever' || name === 'grindstone') {
        // face rule: a side face puts it on the wall, facing out; floor and ceiling take the facing of the placer
        if (!takes('face', ['floor', 'wall', 'ceiling']) || !takes('facing', SIDES)) return notYet(formatEntry(name, asked));
        const where = asked.face ? [asked.face] : ['floor', 'wall', 'ceiling'];
        const yaw = facing ? YAW[facing] : null;
        ways = where.flatMap(face => face === 'wall' ? clicks(facing ? [OPPOSITE[facing]] : SIDES, { yaw })
            : [click(face === 'floor' ? 'down' : 'up', { yaw })]);
    } else if (name === 'hopper') {
        // hopper rule: the spout points into the block clicked, and down when that is above or below
        if (!takes('facing', [...SIDES, 'down'])) return notYet(formatEntry(name, asked));
        ways = clicks(!facing ? ANY : facing === 'down' ? ['down', 'up'] : [facing]);
    } else if (ON_FACE.test(name)) {
        if (!takes('facing', [...SIDES, 'up', 'down'])) return notYet(formatEntry(name, asked));
        ways = clicks(facing ? [OPPOSITE[facing]] : ANY);
    } else if (LOOKS_BACK.test(name) || name === 'observer') {
        // the block faces back along the line of sight; the observer alone faces along it
        if (!takes('facing', [...SIDES, 'up', 'down'])) return notYet(formatEntry(name, asked));
        const look = facing && (name === 'observer' ? facing : OPPOSITE[facing]);
        const yaw = !look ? null : look === 'up' || look === 'down' ? 0 : YAW[look];
        const pitch = !look ? null : look === 'up' ? PI / 2 : look === 'down' ? -PI / 2 : 0;
        ways = clicks(ANY, { yaw, pitch });
    } else if (FACES_PLACER.test(name) || FACES_AWAY.test(name) || name.endsWith('anvil')) {
        if (!takes('facing', SIDES)) return notYet(formatEntry(name, asked));
        let look = null;
        // anvil rule: it faces a quarter turn to the right of the placer
        if (facing) look = name.endsWith('anvil') ? LEFT_OF[facing] : FACES_PLACER.test(name) ? OPPOSITE[facing] : facing;
        ways = clicks(ANY, { yaw: look && YAW[look] });
    } else {
        // the rest connect or sit by themselves: only the cell matters
        ways = clicks(ANY);
    }

    const derived = derivedOf(name);
    for (const [key, value] of Object.entries(asked)) {
        if (steered.includes(key) || derived.includes(key) || IGNORED_PROPERTIES.includes(key)) continue;
        if (!(key in AS_NEW) || String(AS_NEW[key]) !== String(value)) return notYet(formatEntry(name, asked));
    }

    if (FALLS.test(name) || NEEDS_FLOOR.test(name)) {
        if (!at(0, -1, 0)?.solid) return refuse('nothing holds it up; it needs a block below');
    }

    const needed = [...new Set(ways.map(way => way.side))];
    const item = Object.keys(materialsFor({ palette: [name], blocks: [[1, 0]] }).items)[0];
    ways = ways.filter(way => way.side === 'here' || at(...way.ref)?.solid)
        .filter(way => way.side === 'here' || !mergesInto(at(...way.ref), item, way))
        .map(way => ({ ...way, sneak: way.side !== 'here' && INTERACTIVE.test(at(...way.ref).name) }))
        // stable: a reference that a click would open comes after the others
        .sort((a, b) => a.sneak - b.sneak);
    if (ways.length === 0) {
        const places = needed.map(side => side === 'down' ? 'below' : side === 'up' ? 'above' : `on its ${side} side`);
        return refuse(`nothing to place it against; it needs a block ${list(places)}`);
    }

    return { ok: true, wanted: { name, properties: asked }, item, count, offset, fills, merge, ways };
}

// every cell around firm and full, so that nothing but the block itself can be the reason for a refusal
const FIRM = () => ({ name: 'stone', properties: {}, solid: true, full: true });

/** Whether placing this block is beyond me wherever it goes: what repairBuild passes over as not placed exactly. */
export function cannotPlace({ name, properties }) {
    const plan = placementFor({ name, properties: stateOf(name, properties) }, FIRM, { replacing: true });
    return !plan.ok && /exactly yet/.test(plan.reason);
}
