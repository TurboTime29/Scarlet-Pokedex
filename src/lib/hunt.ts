import { bst, isFinal, mainForm } from '../data/db'
import type { Db, DexId, Encounters, EvoNode, FixedSpawn, Form, Species, WildSpawn } from '../data/types'
import { isDlcForm } from './dlc'
import { EVO_CODES, STARTER_CODES, violetTrade, type EvoCode, type ExclusiveCode, type StarterCode } from '../data/linkCodes'
import { FORM_NOTES } from '../data/formNotes'

/** One place to catch a hunt target: a wild spawn (with odds) or a fixed spot. */
export type Spot =
  | { kind: 'wild'; w: WildSpawn }
  | { kind: 'fixed'; x: FixedSpawn }

export interface HuntEntry {
  species: Species
  form: Form
  /** number in `dexOf`: the dex being hunted, or for "all" the first dex it's in (Paldea, Kitakami, Blueberry) */
  dexNo: number
  dexOf: DexId
  bst: number
  /** highest BST it can reach by evolving in the base game (itself if final) */
  topBst: number
  topName: string | null
  final: boolean
  /** best first: wild by odds, fixed spots after */
  spots: Spot[]
  /** conditions every spot shares (e.g. "only after beating the main story"), so it can't be caught without them */
  conditions: string[]
  /** times of day it can be caught at all (0 morning … 3 night); fixed spots count as any time */
  times: boolean[]
  /** How to get it when it can't be caught in the wild (then `spots` is empty). */
  via?: Via
  /** species with several forms: each form and how to get it (any one form registers the dex entry) */
  forms?: FormWay[]
}

/** One form of a multi-form species: its own spots, a trade for Violet-only forms, and/or a how-to note. */
export interface FormWay {
  form: Form
  spots: Spot[]
  via?: Via
  note?: string
}

/** Forms worth listing: not battle-only, and (without the DLC) not a DLC regional form. */
export const variantForms = (s: Species, dlc = false) => s.forms.filter((f) => !f.battleOnly && (dlc || !isDlcForm(s, f)))

/** One dex, or "all" three as one list (each Pokémon once). */
export type HuntDex = DexId | 'all'
export const DEX_ORDER: DexId[] = ['paldea', 'kitakami', 'blueberry']

/** Which dex to hunt, and whether the DLC regions (Kitakami, Blueberry Academy) can be reached. */
export interface HuntOptions { dex: HuntDex; dlc: boolean }
const BASE_GAME: HuntOptions = { dex: 'paldea', dlc: false }

/** Ways to register a Paldea dex entry that has no wild spawn or fixed spot in Scarlet. */
export type Via =
  /** Violet-only: trade on this link code (evolveFrom = trade for that one, then evolve) */
  | { kind: 'trade'; entry: ExclusiveCode; evolveFrom: string | null }
  /** evolve `from`; `code` = mirror-trade link code for trade evolutions; `raids` = Tera Raid star levels it also appears in */
  | { kind: 'evolve'; from: Species; how: string | null; code: EvoCode | null; raids: number[] }
  /** gift or one-time story encounter, with how-to steps; `codes` = starter swap codes */
  | { kind: 'special'; gift: boolean; group: string; loc: string; steps: string[]; codes: StarterCode[] }

export type Method = 'catch' | 'evolve' | 'trade' | 'special'
export const methodOf = (h: HuntEntry): Method => h.via?.kind ?? 'catch'
/** easiest first */
export const METHOD_ORDER: Method[] = ['catch', 'evolve', 'trade', 'special']

export const STAT_KEYS = ['bst', 'hp', 'atk', 'def', 'spa', 'spd', 'spe', 'top', 'odds', 'dex'] as const
export type SortKey = (typeof STAT_KEYS)[number]

/** The form a spawn is: its own, else the one that region's dex shows (Johto Wooper in Kitakami). */
const formFor = (s: Species, x: { f?: string; r: DexId }) =>
  s.forms.find((f) => f.slug === (x.f ?? s.dexForm[x.r] ?? s.dexForm.paldea)) ?? mainForm(s)

const TITAN = /titan/i

// Dex entries with no way to get them in the game world (Serebii: "Transfer from Pokémon HOME or obtain from event").
const EVENT_ONLY: Record<string, string> = {
  'walking-wake': 'Only from a past Tera Raid event, or transferred in from Pokémon HOME. It can’t be found in the game.',
  'iron-leaves': 'Only from a past Tera Raid event, or transferred in from Pokémon HOME. It can’t be found in the game.',
}

/** Condition text for a single spot ('' when it can be caught any time after reaching it). */
export function spotCondition(sp: Spot): string {
  if (sp.kind === 'wild') return sp.w.n && /after|only (appears|spawns) after|main story|titan|league club/i.test(sp.w.n) ? sp.w.n : ''
  if (TITAN.test(sp.x.where)) return 'Only after you’ve beaten it as a Titan Pokémon.'
  return ''
}

const bestPct = (sp: Spot, time: number | null) => (sp.kind === 'wild' ? (time == null ? Math.max(...sp.w.p) : sp.w.p[time]) : -1)

/**
 * Every entry of a dex and how to get it in Scarlet, one entry per species:
 * - catch: wild spawns + fixed spots (no gifts, trades, raids, Violet-only forms; DLC regions only with the DLC)
 * - trade: Violet-only species, with the universal link code
 * - evolve: species with nothing to catch, from their pre-evolution
 * - special: gifts and one-time encounters (first partners, Koraidon, the treasures of ruin, the Loyal Three…)
 * Defaults to the Paldea dex in the base game.
 */
export function buildHunt(db: Db, enc: Record<string, Encounters>, opts: HuntOptions = BASE_GAME): HuntEntry[] {
  const { dex, dlc } = opts
  // the dex a Pokémon is listed (and numbered) under, or undefined when it isn't in the list
  const homeOf = (s: Species): DexId | undefined => (dex === 'all' ? DEX_ORDER.find((d) => s.dex[d] != null) : s.dex[dex] != null ? dex : undefined)
  const reach = (r: DexId) => dlc || r === 'paldea'
  const formOk = (s: Species, f: Form) => dlc || !isDlcForm(s, f)
  const out: HuntEntry[] = []
  const spotsByForm = new Map<string, Map<string, Spot[]>>()
  for (const [slug, e] of Object.entries(enc)) {
    const s = db.bySlug.get(slug)
    const home = s && homeOf(s)
    if (!s || !home) continue
    const byForm = new Map<string, Spot[]>()
    spotsByForm.set(slug, byForm)
    const add = (f: Form, sp: Spot) => { if (formOk(s, f)) byForm.set(f.slug, [...(byForm.get(f.slug) ?? []), sp]) }
    for (const w of e.wild) if (reach(w.r) && w.v !== 'violet') add(formFor(s, w), { kind: 'wild', w })
    for (const x of e.fixed) if (reach(x.r) && x.v !== 'violet' && x.where !== 'Gift' && x.where !== 'Trade') add(formFor(s, x), { kind: 'fixed', x })
    if (!byForm.size) continue
    // One entry per species (any form registers the dex entry), with every form's spots.
    for (const spots of byForm.values()) spots.sort((a, b) => bestPct(b, null) - bestPct(a, null))
    const spots = [...byForm.values()].flat().sort((a, b) => bestPct(b, null) - bestPct(a, null))
    const form = byForm.has(s.dexForm[home] ?? '') ? s.forms.find((f) => f.slug === s.dexForm[home])! : s.forms.find((f) => byForm.has(f.slug))!
    const conds = spots.map(spotCondition)
    const shared = conds.every((c) => c) ? [...new Set(conds)] : []
    const times = [0, 1, 2, 3].map((t) => spots.some((sp) => sp.kind === 'fixed' || sp.w.p[t] > 0))
    const top = topEvolution(db, s, dlc)
    out.push({ species: s, form, dexNo: s.dex[home]!, dexOf: home, bst: bst(form), topBst: top ? bst(mainForm(top)) : bst(form), topName: top?.name ?? null, final: isFinal(db, s, !dlc), spots, conditions: shared, times })
  }
  const covered = new Set(out.map((h) => h.species.slug))
  const ANY_TIME = [true, true, true, true]
  const push = (s: Species, form: Form, via: Via) => {
    const top = topEvolution(db, s, dlc)
    const home = homeOf(s)!
    out.push({ species: s, form, dexNo: s.dex[home]!, dexOf: home, bst: bst(form), topBst: top ? bst(mainForm(top)) : bst(form), topName: top?.name ?? null, final: isFinal(db, s, !dlc), spots: [], conditions: [], times: ANY_TIME, via })
  }
  for (const s of db.species) {
    const home = homeOf(s)
    if (!home) continue
    // A dex entry needs only one form, so a Violet-only form of a species you can already catch
    // (Aqua Breed Tauros) isn't listed.
    if (covered.has(s.slug)) continue
    // Violet-only species: trade for them
    for (const form of s.forms) {
      if (form.ver !== 'violet' || form.battleOnly || !formOk(s, form)) continue
      const trade = violetTrade(s.slug, form.slug)
      if (trade && (dlc || !trade.entry.dlc)) { push(s, form, { kind: 'trade', ...trade }); covered.add(s.slug) }
    }
    if (covered.has(s.slug)) continue
    const form = s.forms.find((f) => f.slug === s.dexForm[home]) ?? mainForm(s)
    if (EVENT_ONLY[s.slug]) {
      push(s, form, { kind: 'special', gift: false, group: 'Event or Pokémon HOME only', loc: 'not in the game world', steps: [EVENT_ONLY[s.slug]], codes: [] })
      continue
    }
    if (form.ver === 'violet') continue
    const e = enc[s.slug]
    const special = e?.special?.find((x) => reach(x.r) && x.v !== 'violet')
    if (special) {
      const gift = !!e?.fixed.some((x) => reach(x.r) && x.where === 'Gift')
      push(s, form, { kind: 'special', gift, group: special.group, loc: special.loc, steps: special.steps, codes: STARTER_CODES.filter((c) => c.a === s.slug || c.b === s.slug) })
      continue
    }
    const parent = preEvolution(db, s)
    if (parent) {
      const from = db.bySlug.get(parent.s)!
      const code = EVO_CODES.find((c) => c.into.s === s.slug && (!c.into.f || c.into.f === form.slug) && (dlc || !c.dlc)) ?? null
      const raids = [...new Set((e?.raids ?? []).filter((r) => reach(r.r) && r.v !== 'violet').map((r) => r.s))].sort()
      push(s, form, { kind: 'evolve', from, how: parent.how ?? null, code, raids })
    }
  }
  // Multi-form species: list each form and how to get that one.
  for (const h of out) {
    const variants = variantForms(h.species, dlc)
    if (variants.length < 2) continue
    const byForm = spotsByForm.get(h.species.slug)
    h.forms = variants.map((f) => {
      const trade = f.ver === 'violet' ? violetTrade(h.species.slug, f.slug) : null
      return {
        form: f,
        spots: byForm?.get(f.slug) ?? [],
        ...(trade && (dlc || !trade.entry.dlc) ? { via: { kind: 'trade' as const, ...trade } } : {}),
        ...(FORM_NOTES[f.slug] ? { note: FORM_NOTES[f.slug] } : {}),
      }
    })
  }
  return out
}

/** The species this one evolves from, and how (from the evolution tree). */
function preEvolution(db: Db, s: Species): { s: string; how?: string } | null {
  if (s.chain == null) return null
  const walk = (n: EvoNode): { s: string; how?: string } | null => {
    for (const k of n.to ?? []) {
      if (k.s === s.slug) return { s: n.s, how: k.how }
      const r = walk(k)
      if (r) return r
    }
    return null
  }
  return walk(db.evolutions[s.chain])
}

/** Highest-BST evolution reachable from this species, base game only unless `dlc` (null if it is already final). */
function topEvolution(db: Db, s: Species, dlc: boolean): Species | null {
  if (s.chain == null) return null
  const find = (n: EvoNode): EvoNode | null => (n.s === s.slug ? n : (n.to ?? []).map(find).find(Boolean) ?? null)
  const node = find(db.evolutions[s.chain])
  let best: Species | null = null
  const walk = (n: EvoNode) => {
    for (const k of n.to ?? []) {
      const sp = db.bySlug.get(k.s)
      if (k.x || !sp || (!dlc && sp.dex.paldea == null)) continue
      if (!best || bst(mainForm(sp)) > bst(mainForm(best))) best = sp
      walk(k)
    }
  }
  if (node) walk(node)
  return best
}

const STAT_INDEX: Partial<Record<SortKey, number>> = { hp: 0, atk: 1, def: 2, spa: 3, spd: 4, spe: 5 }

export function sortValue(h: HuntEntry, key: SortKey, time: number | null): number {
  if (key === 'bst') return h.bst
  if (key === 'top') return h.topBst
  if (key === 'odds') return h.spots.length ? Math.max(...h.spots.map((sp) => bestPct(sp, time))) : -2 - METHOD_ORDER.indexOf(methodOf(h))
  if (key === 'dex') return -(DEX_ORDER.indexOf(h.dexOf) * 1000 + h.dexNo)
  return h.form.stats[STAT_INDEX[key]!]
}
