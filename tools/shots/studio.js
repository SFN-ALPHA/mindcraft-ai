// Draws a picture of the world a bot has loaded, from any point looking at any point. The bot's own camera
// (src/agent/vision/camera.js) only sees out of the bot's eyes, which cannot show the bot beside its work.

import { Viewer } from 'prismarine-viewer/viewer/lib/viewer.js';
import { WorldView } from 'prismarine-viewer/viewer/lib/worldView.js';
import { getBufferFromStream } from 'prismarine-viewer/viewer/lib/simpleUtils.js';
import { getVersion, supportedVersions } from 'prismarine-viewer/viewer/lib/version.js';

import THREE from 'three';
import { createCanvas as createGLCanvas } from 'node-canvas-webgl/lib/index.js';
import { createCanvas, loadImage } from 'canvas';
import { writeFile } from 'node:fs/promises';
import worker_threads from 'node:worker_threads';

globalThis.Worker = worker_threads.Worker;
// the viewer's entity models use THREE as a global, the way its browser bundle provides it
globalThis.THREE = THREE;

const WIDTH = 1280;
const HEIGHT = 720;
// drawn this many times larger and scaled down: headless GL has no anti-aliasing, and block edges crawl without it
const SUPERSAMPLE = 2;
const VIEW_DISTANCE = 4; // in chunks
const FOV = 35; // narrow, so that a small building is not bent by perspective

const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms));

export class Studio {
    constructor (bot) {
        this.bot = bot;
        this.canvas = createGLCanvas(WIDTH * SUPERSAMPLE, HEIGHT * SUPERSAMPLE);
        this.renderer = new THREE.WebGLRenderer({ canvas: this.canvas });
    }

    /**
     * Writes a PNG of the world as the bot has it now.
     * @param {string} file - where to write.
     * @param {object} view - eye and target, both Vec3. With actor true the bot is drawn where it stands,
     * turned towards the eye.
     */
    async picture(file, { eye, target, actor = true }) {
        // a viewer for each picture: a reused one keeps the meshes and block data of the scene before
        const viewer = new Viewer(this.renderer, 1);
        try {
            const asset_version = getVersion(this.bot.version) ?? supportedVersions[supportedVersions.length - 1];
            viewer.setVersion(asset_version);
            // chunks have to be decoded with the real version, or block state ids map to the wrong blocks
            if (asset_version !== this.bot.version) {
                for (const worker of viewer.world.workers) worker.postMessage({ type: 'version', version: this.bot.version });
            }
            const world_view = new WorldView(this.bot.world, VIEW_DISTANCE, target);
            viewer.listen(world_view);
            await world_view.init(target);
            if (actor) this._addBot(viewer, eye);
            await viewer.waitForChunksToRender();
            // textures load on their own, and a section can be counted as done while a newer mesh is still on its way
            await sleep(4000);
            viewer.update();

            viewer.camera.fov = FOV;
            viewer.camera.updateProjectionMatrix();
            viewer.camera.position.set(eye.x, eye.y, eye.z);
            viewer.camera.lookAt(target.x, target.y, target.z);
            this.renderer.render(viewer.scene, viewer.camera);
            await this._write(file);
        } finally {
            for (const worker of viewer.world.workers) await worker.terminate();
        }
    }

    // no username is passed: it would hang a name tag over the head
    _addBot(viewer, eye) {
        const { position, width, height, id } = this.bot.entity;
        const yaw = Math.atan2(position.x - eye.x, position.z - eye.z);
        viewer.updateEntity({ id, name: 'player', pos: position, width, height });
        viewer.updateEntity({ id, pos: position, yaw });
    }

    async _write(file) {
        const large = await loadImage(await getBufferFromStream(this.canvas.createPNGStream()));
        const small = createCanvas(WIDTH, HEIGHT);
        const context = small.getContext('2d');
        context.quality = 'best';
        context.drawImage(large, 0, 0, WIDTH, HEIGHT);
        await writeFile(file, small.toBuffer('image/png', { compressionLevel: 9 }));
        console.log(`wrote ${file}`);
    }

    close() {
        try { this.renderer.getContext().getExtension('STACKGL_destroy_context')?.destroy(); }
        catch (err) { console.warn('Could not free the GL context:', err.message); }
    }
}
