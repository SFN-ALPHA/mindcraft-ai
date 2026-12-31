# Travel between dimensions

The owner asked on 2026-12-31 whether Jarvis can use Nether portals, remember places in the Nether and travel to them.

What the audit found at `v0.2.0`:

- **Nothing handles portals.** No skill or command mentions them. The pathfinder plans inside the loaded world of one dimension; it does not know that a portal leads anywhere, and upstream's patch tells it to avoid portal blocks.
- **The only dimension-aware code** is the death message, which names the dimension.
- **Places are not saved at all** yet. The memory store keeps a dimension with every position, so a Nether place and an overworld place are told apart from the start.
- **Untested:** whether the bot survives a dimension change at all, directly or through the version bridge. The test worlds are flat and no portal has been tried.

The design:

- **Portals are places.** A portal is saved as a place with its dimension, and linked to the portal it comes out at once Jarvis has been through it. He learns a link by walking through, not by the 8-to-1 arithmetic, which only predicts roughly where a portal comes out.
- **`!goToPlace(name)`** is code, not model reasoning. If the place is in the dimension he is in, he walks. If not, it picks the known portal pair with the shortest total walk, goes to the near portal, stands in it until the dimension changes, waits for the world to load, and walks on. Long walks go in legs, because only the chunks near him are loaded.
- **Refusing is part of it.** With no known portal pair, he says so and asks to be shown one. He does not build or light portals in the first version.
- **Nether safety.** The Nether is where a bot dies and loses its inventory: lava lakes, open drops, ghasts, piglins. Before going he checks health, food and gear (one gold armour piece for piglins), and the pathfinder there must not dig or bridge over lava by itself. `keepInventory` matters most here.

Risks to settle in its plan:

- The dimension change through the bridge, including the end-of-tick packets after it.
- Pathfinding quality in real Nether terrain; a tunnel or walkway the owner has built is far safer than open terrain, and a zone can mark it as the route.
- A portal that links somewhere new after another portal is built nearby. Jarvis re-learns the link when he comes out somewhere unexpected.
