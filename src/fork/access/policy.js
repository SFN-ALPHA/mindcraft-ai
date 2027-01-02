// What a guest may run. Every command is classified here, and one that is not is refused for guests, so a command
// added later has to be classified on purpose: tests/unit/access_policy.test.js fails until it is.

import { isNatural } from './blocks.js';

// guest: a guest may run it. body: it takes over what the bot is doing, which a guest may not do to work that is not
// a guest's. unless: arguments a guest may not use. cannot: how the refusal says what is not allowed.
// ownerOnly: not on the bot's own turn, unless words of the owner's that still count name the player.
// narrows: it only takes access away, so a guest's words do not hold it back.
// needsName: a model may run it only if words of the owner's that still count name the player.
// asked: not on the bot's own turn at all, since it opens protected ground or ends a protection.
const group = (names, rule) => Object.fromEntries(names.map(name => [name, Object.freeze(rule)]));

const same = (a, b) => String(a).trim().toLowerCase() === String(b).trim().toLowerCase();

export const POLICY = Object.freeze({
    // they only look
    ...group(['!stats', '!inventory', '!nearbyBlocks', '!blockAt', '!locate', '!describeBlocks', '!scanBlocks',
        '!craftable', '!entities', '!modes', '!getCraftingPlan', '!listTemplates', '!describeTemplate',
        '!compareTemplate', '!checkTemplate', '!identifyBuild', '!repairPlan', '!findSite', '!studyInfo', '!pointedAt', '!baseInfo', '!sources', '!permissionsAt', '!whoCanTalk',
        '!patrolPlan', '!patrolStatus'], { guest: true }),
    // what the chest registry already holds
    ...group(['!storageOverview', '!storageSection', '!whereIs', '!chestInfo', '!stockReport', '!materialsPlan'], { guest: true }),
    // moving and looking: over when the request is over
    ...group(['!stop', '!goTo', '!goToPlace', '!follow', '!moveAway', '!goToSurface', '!lookAt', '!viewChest',
        '!showVillagerTrades'], { guest: true, body: true }),
    // what the bot makes and carries
    ...group(['!consume', '!equip', '!putInChest', '!craftRecipe', '!smeltItem'], { guest: true, body: true }),
    // items are what a guest may ask for, for themselves. On a held turn, the owner may be given them too
    ...group(['!givePlayer'], {
        guest: true, body: true, cannot: 'have things given to anyone but themselves',
        unless: ([player], { guest, also }) => ![guest, ...also].some(name => same(name, player)),
    }),
    // gathering what the world grows, not what someone built with
    ...group(['!collectBlocks'], {
        guest: true, body: true, cannot: 'have me collect anything but natural blocks, such as logs, stone, dirt and crops',
        unless: ([type]) => !isNatural(type),
    }),
    // waiting is a chore, but a strict stay turns self-defence off
    ...group(['!stay'], { guest: true, body: true, cannot: 'have me stop defending myself', unless: ([, strict]) => strict === true }),

    // generated code can do anything at all
    ...group(['!newAction'], { guest: false, cannot: 'have me write and run new code' }),
    // they can wreck a build: dig into it, fill over it, set it alight
    ...group(['!placeHere', '!placeExact', '!repairBuild', '!scaffoldTo', '!removeScaffold', '!fillBlocks', '!digDown', '!useOn'], { guest: false, cannot: 'have me build, dig or use tools on the world' }),
    // it takes the bot away for as long as the round lasts
    ...group(['!patrol'], { guest: false, cannot: 'send me on patrol' }),
    // players, pets and livestock can be killed
    ...group(['!attack'], { guest: false, cannot: 'have me attack anything' }),
    // what is stored or carried is the owner's
    ...group(['!takeFromChest', '!clearFurnace'], { guest: false, cannot: 'have me take things out of chests and furnaces' }),
    ...group(['!tradeWithVillager'], { guest: false, cannot: 'have me trade away what I carry' }),
    ...group(['!discard'], { guest: false, cannot: 'have me throw items away' }),
    // sleeping in a bed sets where the bot comes back after it dies
    ...group(['!goToBed'], { guest: false, cannot: 'move where I come back after dying' }),
    // they outlast the request, or stop the bot
    ...group(['!goal', '!endGoal', '!setMode', '!setTimer', '!stfu', '!restart', '!clearChat', '!messageBot'],
        { guest: false, cannot: 'change how I behave' }),
    // it searches the owner's memories and past conversations
    ...group(['!recall'], { guest: false, cannot: 'search what I remember' }),
    // the thoughts are the owner's, and thinking harder holds the model's one slot
    ...group(['!think'], { guest: false, cannot: 'have me think longer' }),
    ...group(['!thoughts', '!thought'], { guest: false, cannot: 'read my kept thoughts' }),
    // what is kept, and trusted later
    ...group(['!remember', '!forget', '!pin'], { guest: false, cannot: 'change what I remember' }),
    ...group(['!rememberPlace', '!forgetPlace'], { guest: false, cannot: 'change the places I know' }),
    ...group(['!protectArea'], { guest: false, cannot: 'change the base\'s zones' }),
    ...group(['!allowArea', '!markZone', '!unmarkZone'], { guest: false, asked: true, cannot: 'change the base\'s zones' }),
    ...group(['!setSource', '!removeSource'], { guest: false, cannot: 'change where things come from' }),
    ...group(['!addRule', '!removeRule'], { guest: false, cannot: 'change the rules' }),
    ...group(['!captureTemplate', '!deleteTemplate', '!studyBuild', '!studyBox', '!studyAnswer', '!studySave', '!studyCancel',
        '!newTemplate', '!copyTemplate', '!templateSet', '!templateLayer', '!templateReplace', '!templateResize', '!templateTurn'],
        { guest: false, cannot: 'change the saved templates' }),
    // scanning, counting, planning and carrying out: they open the owner's chests or change how the room is kept
    ...group(['!scanStorage', '!suggestLabels', '!countChest', '!auditStorage', '!planStore', '!planFetch', '!planTidy',
        '!planMove'], { guest: false, cannot: 'have me scan, count or plan the chest room' }),
    ...group(['!storeIn', '!takeFrom', '!runStoragePlan', '!storeItems', '!fetchItems'],
        { guest: false, cannot: 'have me move things in or out of the chest room' }),
    // it takes from the chests, and may dig
    ...group(['!getMaterials'], { guest: false, cannot: 'have me get materials out of the chests' }),
    ...group(['!labelChest', '!forgetChest', '!setStockTarget'],
        { guest: false, cannot: 'change how the chest room is kept' }),
    ...group(['!keepList', '!setKeepList'], { guest: false, cannot: 'see or change what I keep on myself' }),
    // who is listened to is the owner's alone to say
    ...group(['!allowUser'], { guest: false, ownerOnly: true, needsName: true, cannot: 'change who I listen to' }),
    ...group(['!revokeUser'], { guest: false, ownerOnly: true, narrows: true, cannot: 'change who I listen to' }),
});

// as a word of its own, in any case
export const mentions = (text, name) => new RegExp(`(?<![\\w.])${String(name).trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?!\\w)`, 'i')
    .test(String(text));

/**
 * Why a command may not run, as a sentence for the model and the player, or undefined if it may.
 * @param {string} command - with the "!".
 * @param {Object} turn
 * @param {'owner'|'guest'|'self'|'stranger'} turn.role - whose turn it is.
 * @param {string} turn.speaker
 * @param {string[]} turn.owners - refusals send people to the first.
 * @param {any[]} [turn.args] - the command's arguments, in order.
 * @param {string|null} [turn.held] - a guest whose words hold an owner's turn, or the bot's own, to a guest's limits.
 * @param {boolean} [turn.busy] - the bot is doing something no guest asked for.
 * @param {string[]} [turn.words] - for a model's turn, what the owner said that names the player and still counts. None
 *     for a command given directly.
 */
export function refusalFor(command, { role, speaker, owners, args = [], held = null, busy = false, words }) {
    const rule = POLICY[command];
    const owner = owners[0];
    if (role === 'stranger')
        return `Refused: ${speaker} is not someone I take requests from. Only ${owner} can ask me, or a player ${owner} lets in.`;
    if (role === 'self' && rule?.ownerOnly && !words?.some(text => mentions(text, args[0])))
        return `Refused: who I listen to changes only when ${owner} asks, never on my own. Ask ${owner}.`;
    if (role === 'self' && rule?.asked)
        return `Refused: zones are changed only when ${owner} asks, never on my own. Ask ${owner}.`;
    const limited = role === 'guest' || (!!held && !rule?.narrows);
    if (!limited) {
        if (rule?.needsName && words && !words.some(text => mentions(text, args[0])))
            return `Refused: ${owner} did not name ${args[0]} in what they just said. Ask ${owner} to name the player to let in.`;
        return undefined;
    }

    const who = role === 'guest' ? `${speaker} is a guest and guests`
        : `${held}, a guest, has spoken since ${owner} did, so I keep to what a guest may do, and guests`;
    const ask = role === 'guest' ? `Only ${owner} can.` : `Ask ${owner} to say it again.`;
    if (!rule?.guest) return `Refused: ${who} cannot ${rule?.cannot ?? `use ${command.slice(1)}`}. ${ask}`;
    const context = role === 'guest' ? { guest: speaker, also: [] } : { guest: held, also: owners };
    if (rule.unless?.(args, context)) return `Refused: ${who} cannot ${rule.cannot}. ${ask}`;
    // nor may a turn a guest's words hold back end what is under way, whoever's turn it is
    if (rule.body && busy) {
        return role === 'guest'
            ? `Refused: ${speaker} is a guest, and I am in the middle of something for ${owner}. Ask again when it is done, or ask ${owner}.`
            : `Refused: ${held}, a guest, has spoken since ${owner} did, and I am in the middle of something for ${owner}. ${ask}`;
    }
    return undefined;
}
