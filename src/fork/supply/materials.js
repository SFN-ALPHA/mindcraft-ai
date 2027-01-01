// The materials plan: what it takes to end up with a list of items, as steps in the order they can be done. It
// finds out and proposes; it touches neither the game nor a model, and it decides nothing for the owner. Called
// again with what the bot then carries, it gives what is left.
// No function throws: a bad call answers { ok: false, error }.

import { orderSteps } from './order.js';
import { planText, TEXT_CHARS } from './plan_text.js';
import { byTier, categoriesOf, FILLED, fuelRate, GATHERED, speciesOf, usualRank, WOODS } from './recipes.js';

const MOST_WANTS = 100;
const MOST_COUNT = 100_000;
const STATIONS = ['crafting_table', 'furnace'];
const TOOL = /_(pickaxe|axe|shovel|hoe|sword)$|^shears$/;

const clean = (name) => typeof name === 'string' ? name.trim().toLowerCase().replace(/^minecraft:/, '') : '';
const add = (map, key, n) => map.set(key, (map.get(key) ?? 0) + n);
const isAmount = (n) => Number.isFinite(n) && n >= 1;

function readWants(wants) {
    if (!Array.isArray(wants) || wants.length === 0 || wants.length > MOST_WANTS)
        throw new Error(`Say what is wanted as a list of 1 to ${MOST_WANTS} items with counts.`);
    const merged = new Map();
    for (const want of wants) {
        const name = clean(want?.name);
        const count = want?.count ?? 1;
        if (!name || !Number.isInteger(count) || count < 1 || count > MOST_COUNT)
            throw new Error(`Each want needs an item name and a count from 1 to ${MOST_COUNT}.`);
        add(merged, name, count);
    }
    return [...merged].map(([name, count]) => ({ name, count }));
}

// the ingredients that every one of some recipes has
function sharedInputs(recipes) {
    const [first, ...rest] = recipes;
    return new Set(Object.keys(first?.in ?? {}).filter(input => rest.every(recipe => recipe.in[input])));
}

function readCounts(counts) {
    const map = new Map();
    for (const [name, n] of Object.entries(counts ?? {}))
        if (isAmount(n)) add(map, clean(name), Math.floor(n));
    return map;
}

class Planner {
    constructor(context) {
        this.context = context;
        this.data = context.data;
        const prefer = Array.isArray(context.prefer) ? { avoid: context.prefer } : { ...context.prefer };
        this.avoid = [prefer.avoid ?? []].flat().map(clean);
        delete prefer.avoid;
        this.liked = Object.values(prefer).flat().map(clean).filter(Boolean);
        this.likedFuel = clean(prefer.fuel);
        this.sources = (context.sources ?? []).filter(source => source?.resource && source.where);

        this.have = readCounts(context.inventory);
        const tools = Array.isArray(context.tools)
            ? Object.fromEntries(context.tools.map(tool => [tool, 1])) : context.tools;
        for (const [name, n] of readCounts(tools)) this.have.set(name, Math.max(n, this.have.get(name) ?? 0));
        this.nearby = new Set((context.stations ?? []).map(clean));

        this.lots = new Map();
        this.parts = new Map();
        this.known = new Map();
        this.finds = new Map();
        this.surplus = new Map();
        this.surplusFrom = new Map();
        this.heat = new Map();
        this.steps = [];
        this.stations = new Map();
        this.tools = new Map();
        this.kept = new Map();
        this.missing = new Map();
        this.choices = new Map();
        this.species = new Set();
        this.mined = new Map();
        this.stale = new Set();
        this.oldest = 0;
    }

    // ---- what is there

    // an item's stacks in storage, as the record has them: [{ chest, count }]
    lotsOf(item) {
        if (!this.lots.has(item)) {
            const where = this.context.where?.(item) ?? [];
            const lots = (Array.isArray(where) ? where
                : Object.entries(where).map(([chest, count]) => ({ chest, count })))
                .filter(lot => isAmount(lot?.count))
                .map(lot => ({ chest: lot.chest ?? null, count: Math.floor(lot.count), age: lot.age,
                    stale: lot.stale === true }));
            const total = this.context.stock?.(item);
            const listed = lots.reduce((sum, lot) => sum + lot.count, 0);
            if (isAmount(total) && total > listed) lots.push({ chest: null, count: Math.floor(total) - listed });
            this.lots.set(item, lots);
        }
        return this.lots.get(item);
    }

    stored(item) {
        return this.lotsOf(item).reduce((sum, lot) => sum + lot.count, 0);
    }

    held(item, state = this) {
        return (state.have.get(item) ?? 0) + (state.surplus.get(item) ?? 0)
            + (state.lots.get(item) ?? this.lotsOf(item)).reduce((sum, lot) => sum + lot.count, 0);
    }

    avoided(item) {
        return this.avoid.some(word => item === word
            || (WOODS.includes(word) && (item.startsWith(`${word}_`) || item.startsWith(`stripped_${word}_`))));
    }

    preferred(inputs) {
        return inputs.some(input => this.liked.some(word => input === word || speciesOf(input) === word));
    }

    sourceFor(item) {
        const animals = (this.found(item)?.mobs.length ?? 0) > 0;
        for (const word of categoriesOf(item, { animals })) {
            const source = this.sources.find(one => clean(one.resource) === word);
            if (source) return { resource: word, where: source.where, kind: source.kind ?? 'place' };
        }
        return null;
    }

    // a source named for this very item or wood, which is a reason to choose it over another
    namedSource(item, depth = 2) {
        const source = this.sourceFor(item);
        if (source && (source.resource === item || source.resource === speciesOf(item))) return true;
        return depth > 0 && this.data.recipes(item)
            .some(recipe => Object.keys(recipe.in).some(input => this.namedSource(input, depth - 1)));
    }

    // an unpacking or a conversion back, which is for what is already there and never a thing to go and make
    onlyFromStock(recipe) {
        const inputs = Object.keys(recipe.in);
        const reversible = inputs.some(input => this.data.recipes(input).some(back => back.in[recipe.out]));
        if (!reversible) return false;
        return this.data.smelted(recipe.out) || (inputs.length === 1 && recipe.count > 1
            && !this.data.smelted(inputs[0]) && !GATHERED.has(inputs[0]));
    }

    usable(item, path) {
        return this.data.recipes(item).filter(recipe => Object.keys(recipe.in)
            .every(input => input !== item && !path.includes(input) && !this.avoided(input)));
    }

    // the recipes that are a way to make something, as against unpacking what is there
    makers(item, path) {
        return this.usable(item, path).filter(recipe => !this.onlyFromStock(recipe));
    }

    // `path` is what is being made on the way here, which can't be used to make it; `depth` only bounds the search
    obtainable(item, path = [], depth = 0) {
        if (this.held(item) > 0 || this.found(item)?.silkOnly === false) return true;
        if (depth > 5 || GATHERED.has(item)) return false;
        if (this.known.has(item)) return this.known.get(item);
        const can = this.makers(item, path).some(recipe => Object.keys(recipe.in)
            .every(input => this.obtainable(input, [...path, item], depth + 1)));
        // a no found on the way down may only be because of the way there
        if (can || path.length === 0) this.known.set(item, can);
        return can;
    }

    found(item) {
        if (!this.finds.has(item)) this.finds.set(item, this.data.found(item));
        return this.finds.get(item);
    }

    // ---- what can be had from what is there, tried on a copy so that nothing is used up

    copy(state = this) {
        return { have: new Map(state.have), surplus: new Map(state.surplus), lots: new Map(state.lots) };
    }

    // everything an item could be made of, at any depth
    madeOf(item) {
        if (!this.parts.has(item)) {
            const found = new Set();
            const queue = [item];
            for (const one of queue) {
                for (const recipe of this.data.recipes(one)) {
                    for (const input of Object.keys(recipe.in)) {
                        if (input === item || found.has(input)) continue;
                        found.add(input);
                        queue.push(input);
                    }
                }
            }
            this.parts.set(item, [...found]);
        }
        return this.parts.get(item);
    }

    probe(state, item, n, path, depth = 0) {
        let left = n;
        for (const map of [state.surplus, state.have]) {
            const taken = Math.min(left, map.get(item) ?? 0);
            if (taken > 0) add(map, item, -taken);
            left -= taken;
        }
        const lots = (state.lots.get(item) ?? this.lotsOf(item)).map(lot => ({ ...lot }));
        for (const lot of lots) {
            const taken = Math.min(left, lot.count);
            lot.count -= taken;
            left -= taken;
        }
        state.lots.set(item, lots);
        if (left === 0) return true;
        // nothing it could be made of is there, which saves most of the trying
        if (depth >= 4 || !this.madeOf(item).some(input => this.held(input, state) > 0)) return false;
        for (const recipe of this.usable(item, path)) {
            const batches = this.batchesHeld(state, recipe, Math.ceil(left / recipe.count), path, depth);
            if (batches === 0) continue;
            for (const [input, per] of Object.entries(recipe.in))
                this.probe(state, input, per * batches, [...path, item], depth + 1);
            const made = batches * recipe.count;
            if (made >= left) {
                add(state.surplus, item, made - left);
                return true;
            }
            left -= made;
        }
        return false;
    }

    // the largest number up to `limit` that fits, given that whatever is less than a number that fits does too
    most(limit, fits) {
        let low = 0;
        let high = limit;
        while (low < high) {
            const middle = Math.ceil((low + high) / 2);
            if (fits(middle)) low = middle;
            else high = middle - 1;
        }
        return low;
    }

    // how many times a recipe can be run, up to `limit`, on what is there
    batchesHeld(state, recipe, limit, path, depth = 0) {
        return this.most(limit, (batches) => {
            const trial = this.copy(state);
            return Object.entries(recipe.in)
                .every(([input, per]) => this.probe(trial, input, per * batches, [...path, recipe.out], depth + 1));
        });
    }

    // a rough count of an item that is there or could be made from what is, to compare choices by
    supply(item, path = []) {
        let n = this.held(item);
        if (path.length < 2) {
            for (const recipe of this.usable(item, path)) {
                n += Math.min(...Object.entries(recipe.in)
                    .map(([input, per]) => Math.floor(this.supply(input, [...path, item]) / per))) * recipe.count;
            }
        }
        return n;
    }

    // ---- taking and making

    step(step, deps) {
        const blocked = new Set();
        const ids = new Set();
        for (const dep of deps) {
            if (typeof dep === 'string') blocked.add(dep);
            else {
                ids.add(dep);
                for (const name of this.steps[dep].blocked) blocked.add(name);
            }
        }
        const id = this.steps.length;
        this.steps.push({ ...step, id, deps: ids, blocked });
        return id;
    }

    // takes from what is spare, then carried, then stored
    draw(item, n) {
        const deps = new Set();
        let left = n;
        const spare = Math.min(left, this.surplus.get(item) ?? 0);
        if (spare > 0) {
            add(this.surplus, item, -spare);
            for (const id of this.surplusFrom.get(item) ?? []) deps.add(id);
            left -= spare;
        }
        const carried = Math.min(left, this.have.get(item) ?? 0);
        if (carried > 0) add(this.have, item, -carried);
        left -= carried;

        const visited = new Set(this.steps.filter(step => step.kind === 'take').map(step => step.chest));
        const number = (chest) => Number(String(chest).slice(1)) || 0;
        const lots = this.lotsOf(item).map(lot => ({ ...lot }));
        const order = [...lots].sort((a, b) => visited.has(b.chest) - visited.has(a.chest) || b.count - a.count
            || number(a.chest) - number(b.chest));
        for (const lot of order) {
            const taken = Math.min(left, lot.count);
            if (taken === 0) continue;
            lot.count -= taken;
            left -= taken;
            if (lot.stale) this.stale.add(lot.chest ?? 'storage');
            this.oldest = Math.max(this.oldest, lot.age ?? this.context.stockAge ?? 0);
            deps.add(this.step({ kind: 'take', chest: lot.chest, items: [{ name: item, count: taken }] }, []));
        }
        this.lots.set(item, lots);
        return { left, deps };
    }

    // ends up with n of an item; answers the steps that have to come first
    need(item, n, path = [], { wanted = false } = {}) {
        // what is wanted by name may be taken even if it is not to be used for making things
        const { left: short, deps } = wanted || !this.avoided(item) ? this.draw(item, n)
            : { left: n, deps: new Set() };
        let left = short;
        const take = (id, made) => {
            const used = Math.min(left, made);
            if (made > used) {
                add(this.surplus, item, made - used);
                this.surplusFrom.set(item, [...this.surplusFrom.get(item) ?? [], id]);
            }
            deps.add(id);
            left -= used;
        };

        // whole crafts from what is there come before any preference
        const recipes = this.usable(item, path);
        const order = (a, b) => this.preferred(Object.keys(b.in)) - this.preferred(Object.keys(a.in))
            || this.rank(a) - this.rank(b);
        while (left > 0) {
            let best = null;
            for (const recipe of [...recipes].sort(order)) {
                const batches = this.batchesHeld(this, recipe, Math.ceil(left / recipe.count), path);
                if (batches * recipe.count > (best ? best.batches * best.recipe.count : 0))
                    best = { recipe, batches };
            }
            if (!best) break;
            this.choose(best.recipe, recipes, this.whereHeld(best.recipe));
            take(this.make(best.recipe, best.batches, path), best.batches * best.recipe.count);
        }
        if (left === 0) return deps;

        const makers = GATHERED.has(item) ? [] : this.makers(item, path);
        let fresh = makers.filter(recipe => Object.keys(recipe.in)
            .every(input => this.obtainable(input, [...path, item])));
        // when it can only be made and something for it can't be got, it is planned so that the something is named
        if (fresh.length === 0 && (!this.found(item) || this.found(item).silkOnly)) fresh = makers;
        if (fresh.length === 0) {
            for (const dep of this.gather(item, left, path)) deps.add(dep);
            return deps;
        }
        const common = sharedInputs(fresh);
        const scored = fresh.map(recipe => {
            // what every choice needs says nothing about which to take
            const differing = Object.entries(recipe.in).filter(([input]) => !common.has(input));
            const inputs = differing.length > 0 ? differing : Object.entries(recipe.in);
            const needed = inputs.reduce((sum, [, per]) => sum + per, 0) * Math.ceil(left / recipe.count);
            const there = inputs.reduce((sum, [input, per]) =>
                sum + Math.min(per * Math.ceil(left / recipe.count), this.supply(input, [item])), 0);
            return { recipe, liked: this.preferred(Object.keys(recipe.in)), part: there / needed,
                source: inputs.some(([input]) => this.namedSource(input)),
                same: inputs.some(([input]) => this.species.has(speciesOf(input))) };
        }).sort((a, b) => b.liked - a.liked || b.part - a.part || b.source - a.source || b.same - a.same
            || this.rank(a.recipe) - this.rank(b.recipe));
        const [best] = scored;
        const why = best.liked ? 'you prefer it' : best.part > 0 ? 'some is on hand' : best.source
            ? 'it has a named source' : best.same ? 'the same as the rest' : 'none on hand, the usual one';
        this.choose(best.recipe, fresh, why);
        const batches = Math.ceil(left / best.recipe.count);
        take(this.make(best.recipe, batches, path), batches * best.recipe.count);
        return deps;
    }

    rank(recipe) {
        return Object.keys(recipe.in).reduce((sum, input) => sum + usualRank(input), 0);
    }

    // which of what a recipe uses is there, and where
    whereHeld(recipe, path = []) {
        for (const input of Object.keys(recipe.in)) {
            if ((this.have.get(input) ?? 0) > 0) return `${input} is carried`;
            const lot = this.lotsOf(input).find(one => one.count > 0);
            if (lot) return `${input} is in ${lot.chest ?? 'storage'}`;
            if ((this.surplus.get(input) ?? 0) > 0) return `${input} is left over`;
            if (path.length < 3) {
                for (const below of this.usable(input, path)) {
                    const found = this.whereHeld(below, [...path, input]);
                    if (found) return found;
                }
            }
        }
        return null;
    }

    // notes a choice worth telling: one between different materials, not between forms of the same wood
    choose(recipe, among, why) {
        const common = sharedInputs(among);
        const key = (one) => [...new Set(Object.keys(one.in).filter(input => !common.has(input))
            .map(input => speciesOf(input) ?? input))].sort().join('+');
        for (const input of Object.keys(recipe.in)) if (speciesOf(input)) this.species.add(speciesOf(input));
        const chose = key(recipe);
        const others = [...new Set([...among].sort((a, b) => this.rank(a) - this.rank(b)).map(key))]
            .filter(other => other && other !== chose);
        if (others.length === 0) return;
        const wood = Object.keys(recipe.in).map(speciesOf).find(Boolean);
        const id = wood ? `wood:${wood}` : chose;
        const noted = this.choices.get(id);
        if (!noted) this.choices.set(id, { for: [recipe.out], chose: wood ?? chose, why: why ?? 'on hand', others });
        else if (!noted.for.includes(recipe.out)) noted.for.push(recipe.out);
    }

    make(recipe, batches, path) {
        const deps = new Set();
        const merge = (more) => more.forEach(dep => deps.add(dep));
        const station = recipe.kind === 'smelt' ? 'furnace' : recipe.table ? 'crafting_table' : null;
        const inner = [...path, recipe.out];
        if (station) merge(this.station(station, recipe.out, inner));
        const ingredients = {};
        for (const [input, per] of Object.entries(recipe.in)) {
            ingredients[input] = per * batches;
            merge(this.need(input, per * batches, inner));
        }
        if (recipe.kind === 'craft') {
            return this.step({ kind: 'craft', item: recipe.out, count: recipe.count * batches, times: batches,
                ingredients, table: recipe.table }, deps);
        }
        const [input] = Object.keys(recipe.in);
        const fuel = this.fuel(batches, input, inner);
        merge(fuel.deps);
        return this.step({ kind: 'smelt', input, item: recipe.out, count: batches, fuel: fuel.used }, deps);
    }

    fuel(items, input, path) {
        const deps = new Set();
        const used = [];
        // what is left burning in the same furnace run
        const heat = this.heat.get(input) ?? { room: 0, deps: [] };
        let left = items - Math.min(items, heat.room);
        if (left < items) heat.deps.forEach(dep => deps.add(dep));
        let room = heat.room - (items - left);
        const burn = (name, n) => {
            const got = this.need(name, n, path);
            got.forEach(dep => deps.add(dep));
            used.push({ name, count: n });
            const covers = Math.floor(n * fuelRate(name));
            room += Math.max(0, covers - left);
            left -= Math.min(left, covers);
        };

        const may = (name) => !path.includes(name) && !this.avoided(name);
        const onHand = ['coal', 'charcoal', 'blaze_rod', ...WOODS.map(wood => `${wood}_planks`), 'coal_block']
            .filter(name => may(name) && fuelRate(name) > 0);
        if (this.likedFuel) onHand.sort((a, b) => (b === this.likedFuel) - (a === this.likedFuel));
        for (const name of onHand) {
            if (left === 0) break;
            // planks are made from logs on hand, which burn four times as long that way
            const n = this.most(Math.ceil(left / fuelRate(name)),
                count => this.probe(this.copy(), name, count, path));
            if (n > 0) burn(name, n);
        }

        if (left > 0) {
            const wood = WOODS.filter(one => fuelRate(`${one}_planks`) > 0 && may(`${one}_planks`)
                && may(`${one}_log`)).sort((a, b) => this.liked.includes(b) - this.liked.includes(a)
                || this.namedSource(`${b}_log`) - this.namedSource(`${a}_log`)
                || this.species.has(b) - this.species.has(a))[0];
            const pickaxe = [...this.tools.keys(), ...this.have.keys()].some(name => name.endsWith('_pickaxe'));
            const options = [
                may('coal') && { name: 'coal', cost: Math.ceil(left / 8) + (pickaxe ? 0 : 3),
                    source: !!this.sourceFor('coal') },
                may('charcoal') && this.likedFuel === 'charcoal' && { name: 'charcoal', cost: 0, source: true },
                wood && { name: `${wood}_planks`, cost: Math.ceil(Math.ceil(left / 1.5) / 4),
                    source: !!this.sourceFor(`${wood}_log`) },
            ].filter(Boolean).sort((a, b) => (b.name === this.likedFuel) - (a.name === this.likedFuel)
                || a.cost - b.cost || b.source - a.source);
            if (options.length === 0) {
                this.lack('fuel', left, 'nothing that burns may be used');
                deps.add('fuel');
            } else {
                burn(options[0].name, Math.ceil(left / fuelRate(options[0].name)));
            }
        }
        this.heat.set(input, { room, deps: [...deps].filter(dep => typeof dep === 'number') });
        return { used, deps };
    }

    // a thing that is set down and used, not used up
    station(name, forItem, path) {
        const id = this.stations.get(name);
        if (id !== undefined) {
            this.steps[id].for.add(forItem);
            return new Set([id]);
        }
        const carried = this.nearby.has(name) || this.held(name) - this.stored(name) > 0 || this.kept.has(name);
        const deps = this.nearby.has(name) ? new Set()
            : carried ? new Set(this.kept.get(name) ?? this.surplusFrom.get(name) ?? []) : this.need(name, 1, path);
        const marker = this.step({ kind: 'need_station', station: name, for: new Set([forItem]),
            skip: carried, nearby: this.nearby.has(name) }, deps);
        this.stations.set(name, marker);
        return new Set([marker]);
    }

    tool(allowed, forItem, path) {
        const ready = allowed.find(name => this.tools.has(name));
        if (ready) {
            const id = this.tools.get(ready);
            this.steps[id].for.add(forItem);
            return { name: ready, deps: new Set([id]) };
        }
        let name = allowed.find(one => this.kept.has(one) || (this.held(one) - this.stored(one)) > 0);
        const skip = !!name;
        let deps = new Set(name ? this.kept.get(name) ?? this.surplusFrom.get(name) ?? [] : []);
        if (!name) {
            name = allowed.find(one => this.stored(one) > 0 && !this.avoided(one))
                ?? allowed.find(one => !path.includes(one) && !this.avoided(one) && this.obtainable(one, path));
            if (!name) {
                if (!this.missing.has(allowed[0])) this.lack(allowed[0], 1, `the tool for ${forItem} can't be got`);
                return { name: allowed[0], deps: new Set([allowed[0]]) };
            }
            deps = this.need(name, 1, path);
        }
        const marker = this.step({ kind: 'need_tool', tool: name, for: new Set([forItem]), skip }, deps);
        this.tools.set(name, marker);
        return { name, deps: new Set([marker]) };
    }

    lack(name, count, reason) {
        const known = this.missing.get(name);
        if (known) known.count += count;
        else this.missing.set(name, { name, count, reason });
    }

    gather(item, count, path) {
        const found = this.found(item);
        if (!found || found.silkOnly || this.avoided(item)) {
            this.lack(item, count, this.avoided(item) ? 'you said not to use it' : found?.silkOnly
                ? 'only comes with silk touch' : this.data.recipes(item).length > 0
                    ? 'what it is made from can\'t be got' : 'I know no way to make or gather it');
            return new Set([item]);
        }
        const deps = new Set();
        if (FILLED[item]) this.need(FILLED[item], count, [...path, item]).forEach(dep => deps.add(dep));
        let tool = null;
        if (found.tools?.length > 0) {
            const got = this.tool([...found.tools].sort(byTier), item, [...path, item]);
            tool = got.name;
            got.deps.forEach(dep => deps.add(dep));
            add(this.mined, tool, count);
        }
        deps.add(this.step({ kind: 'gather', item, count, tool, source: this.sourceFor(item),
            blocks: found.blocks.slice(0, 3), mobs: found.mobs.slice(0, 3) }, deps));
        return deps;
    }

    // ---- the whole plan

    plan(wants) {
        const met = [];
        // a station or a tool that is wanted anyway is got first, and then used
        const first = (want) => STATIONS.includes(want.name) ? 0 : TOOL.test(want.name) ? 1 : 2;
        for (const want of [...wants].sort((a, b) => first(a) - first(b))) {
            if (!this.data.has(want.name)) {
                this.lack(want.name, want.count, 'there is no item by that name');
                continue;
            }
            if ((this.have.get(want.name) ?? 0) >= want.count) met.push({ ...want });
            const deps = this.need(want.name, want.count, [], { wanted: true });
            if (!this.missing.has(want.name)) this.kept.set(want.name, deps);
        }
        return met;
    }

    assumptions() {
        const notes = [];
        if (!this.context.stock && !this.context.where)
            notes.push('Storage is not known, so nothing is taken from chests.');
        if (this.stale.size > 0)
            notes.push(`Changed since counted: ${[...this.stale].sort().join(', ')}. Check before relying on it.`);
        if (this.oldest >= 3_600_000)
            notes.push(`Some storage counts are ${Math.floor(this.oldest / 3_600_000)} hours old.`);
        for (const [tool, blocks] of this.mined) {
            const lasts = this.data.durability(tool);
            if (lasts && blocks > lasts)
                notes.push(`One ${tool} lasts about ${lasts} blocks and ${blocks} are to be dug: take a spare.`);
        }
        return notes;
    }
}

/**
 * What it takes to end up with the wants.
 * @param wants [{ name, count }], item names
 * @param context data (see gameData in recipes.js), inventory { item: count }, tools (names, or { name: count }),
 *   stock(item) and where(item) -> [{ chest, count, age, stale }] from the storage record, stockAge in ms,
 *   sources [{ resource, where, kind }], prefer ({ wood: 'spruce', avoid: [...] }, or a list to avoid),
 *   stations (those already standing near), limit (characters of text)
 * @returns { ok, complete, wants, met, steps, raw, from_storage, missing, choices, assumptions, text }
 */
export function materialsPlan(wants, context = {}) {
    try {
        if (!context?.data) throw new Error('The plan needs the game data of the bot\'s version.');
        const asked = readWants(wants);
        const planner = new Planner(context);
        const met = planner.plan(asked);
        const steps = orderSteps(planner.steps);

        const raw = steps.filter(step => step.kind === 'gather').map(step => ({ item: step.item, count: step.count,
            stacks: step.count / context.data.stackSize(step.item), source: step.source }));
        const stored = new Map();
        for (const step of steps.filter(one => one.kind === 'take')) {
            for (const { name, count } of step.items) {
                if (!stored.has(name)) stored.set(name, { name, count: 0, chests: [] });
                stored.get(name).count += count;
                stored.get(name).chests.push({ chest: step.chest, count });
            }
        }
        const plan = {
            ok: true,
            complete: planner.missing.size === 0,
            wants: asked,
            met,
            steps,
            raw,
            from_storage: [...stored.values()],
            missing: [...planner.missing.values()],
            choices: [...planner.choices.values()],
            assumptions: planner.assumptions(),
        };
        plan.text = planText(plan, { stackSize: (name) => context.data.stackSize(name),
            limit: context.limit ?? TEXT_CHARS });
        return plan;
    } catch (err) {
        return { ok: false, error: `No plan could be made: ${err.message}` };
    }
}

/** Which of a plan's wants are met by what is carried: { ok, done, wants: [{ name, count, have, met }] }. */
export function progress(plan, inventory = {}) {
    try {
        if (!Array.isArray(plan?.wants)) throw new Error('That is not a plan.');
        const carried = readCounts(inventory);
        const wants = plan.wants.map(({ name, count }) => {
            const have = carried.get(name) ?? 0;
            return { name, count, have, met: have >= count };
        });
        return { ok: true, done: wants.every(want => want.met), wants };
    } catch (err) {
        return { ok: false, error: err.message };
    }
}
