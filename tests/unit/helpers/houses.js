// Small houses built in code for the fitting and repair tests: nothing comes from the game's structure files.
import { growBox } from '../../../src/fork/templates/analyse.js';
import { rotateTemplate } from '../../../src/fork/templates/rotate.js';
import { captureTemplate, nonAirBlocks } from '../../../src/fork/templates/template.js';

export const GROUND = 63;
// where the tests put a house: its floor in the ground
export const at = { x: 10, y: GROUND, z: 20 };
export const SHAPES = [[7, 6], [6, 7], [7, 7], [5, 6], [9, 7]];

// flat land: grass at GROUND, three of dirt under it, stone below, air above
export function land() {
    const placed = new Map();
    const unloaded = new Set();
    const scene = {
        placed,
        set(x, y, z, name, properties = {}) {
            placed.set(`${x},${y},${z}`, { name, properties });
            return scene;
        },
        fill(x1, y1, z1, x2, y2, z2, name, properties) {
            for (let x = x1; x <= x2; x++)
                for (let y = y1; y <= y2; y++)
                    for (let z = z1; z <= z2; z++)
                        scene.set(x, y, z, name, properties);
            return scene;
        },
        unload(x, y, z) {
            unloaded.add(`${x},${y},${z}`);
            return scene;
        },
        read(x, y, z) {
            const key = `${x},${y},${z}`;
            if (unloaded.has(key)) return null;
            const block = placed.get(key);
            if (block) return block;
            const name = y > GROUND ? 'air' : y === GROUND ? 'grass_block' : y >= GROUND - 3 ? 'dirt' : 'stone';
            return { name, properties: {} };
        },
        // an explosion: the three lowest layers of the house, and the ground under and around it
        blow(template, turns) {
            const { size } = rotateTemplate(template, turns);
            scene.fill(at.x, at.y, at.z, at.x + size.x - 1, at.y + 2, at.z + size.z - 1, 'air');
            return scene.fill(at.x - 1, GROUND - 3, at.z - 1, at.x + size.x, GROUND, at.z + size.z, 'air');
        },
    };
    return scene;
}

export function build(scene, template, turns = 0, origin = at) {
    for (const { x, y, z, name, properties } of nonAirBlocks(rotateTemplate(template, turns)))
        scene.set(origin.x + x, origin.y + y, origin.z + z, name, properties);
    return scene;
}

// the box a study would grow from the highest built block
export function boxOfBuild(scene) {
    const [key] = [...scene.placed].filter(([, block]) => block.name !== 'air')
        .sort(([a], [b]) => Number(b.split(',')[1]) - Number(a.split(',')[1]))[0];
    const [x, y, z] = key.split(',').map(Number);
    const grown = growBox(scene.read, { x, y, z });
    if (!grown.ok) throw new Error(grown.error);
    return grown.box;
}

// A house of five layers: a floor, two layers of wall with a door, a window, a bed, a table and a torch, a roof of
// stairs and planks, and a ridge with a chimney
export function house({ name = 'home', shape = [7, 6], floor = 'cobblestone', low, wall = 'oak_planks', corner = 'oak_log',
    roof = 'oak_stairs', ridge = 'spruce_planks' } = {}) {
    const [width, depth] = shape;
    const [east, south] = [width - 1, depth - 1];
    const blocks = new Map();
    const set = (x, y, z, block, properties = {}) => blocks.set(`${x},${y},${z}`, { name: block, properties });
    const upright = corner.endsWith('_log') ? { axis: 'y' } : {};
    for (let x = 0; x <= east; x++) {
        for (let z = 0; z <= south; z++) {
            set(x, 0, z, floor);
            const edge_x = x === 0 || x === east, edge_z = z === 0 || z === south;
            for (const y of [1, 2]) {
                if (edge_x && edge_z) set(x, y, z, corner, upright);
                else if (edge_x || edge_z) set(x, y, z, y === 1 ? low ?? wall : wall);
            }
            if (edge_z) set(x, 3, z, roof, { facing: z === 0 ? 'south' : 'north', half: 'bottom', shape: 'straight' });
            else set(x, 3, z, ridge);
        }
    }
    for (let x = 1; x <= east; x++) set(x, 4, 2, ridge);
    set(1, 4, 1, 'bricks');
    set(3, 1, south, 'oak_door', { facing: 'north', half: 'lower', hinge: 'left' });
    set(3, 2, south, 'oak_door', { facing: 'north', half: 'upper', hinge: 'left' });
    set(0, 2, 2, 'glass_pane', { north: true, south: true, east: false, west: false });
    set(1, 1, 1, 'red_bed', { facing: 'east', part: 'foot' });
    set(2, 1, 1, 'red_bed', { facing: 'east', part: 'head' });
    set(east - 1, 1, 1, 'crafting_table');
    set(east - 2, 2, 1, 'wall_torch', { facing: 'south' });
    const read = (x, y, z) => blocks.get(`${x},${y},${z}`) ?? { name: 'air', properties: {} };
    const template = captureTemplate(read, { x: 0, y: 0, z: 0 }, { x: east, y: 4, z: south }, { name });
    if (template.error) throw new Error(template.error);
    return template;
}
