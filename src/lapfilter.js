// Automatic lap filtering: works out which laps are not representative of pace
// (lap 1, pit in/out laps, laps under SC/VSC/red flag, unusually slow laps).

export const FILTERS = [
    { id: 'lap1', label: 'Lap 1' },
    { id: 'pit',  label: 'Pit in/out laps' },
    { id: 'sc',   label: 'SC / VSC / red flag' },
    { id: 'slow', label: 'Slower than 107% of stint median' },
];

const REASON_TEXT = {
    lap1: 'lap 1',
    pit:  'pit in/out lap',
    sc:   'SC / VSC / red flag',
    slow: 'slower than 107% of stint median',
};

const DEFAULT_FILTERS = { lap1: true, pit: true, sc: true, slow: false };
const STORAGE_KEY = 'stint-data:lap-filters';

export function loadFilterPrefs() {
    try {
        return { ...DEFAULT_FILTERS, ...JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}') };
    } catch {
        return { ...DEFAULT_FILTERS };
    }
}

export function saveFilterPrefs(filters) {
    try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(filters));
    } catch {
        // storage unavailable (private mode etc.): prefs just won't persist
    }
}

export function reasonText(reason) {
    return REASON_TEXT[reason] || reason;
}

// Time ranges [start, end] (ms) when the race was neutralised, from /race_control.
// Starts: (VIRTUAL) SAFETY CAR DEPLOYED, or a track-wide red flag.
// Ends: the next track-wide CLEAR / GREEN / CHEQUERED flag.
export function neutralisedPeriods(messages) {
    const periods = [];
    let start = null;
    const sorted = [...(messages || [])].sort((a, b) => Date.parse(a.date) - Date.parse(b.date));

    for (const m of sorted) {
        const text = (m.message || '').toUpperCase();
        const time = Date.parse(m.date);
        const begins = text.includes('SAFETY CAR DEPLOYED') || (m.flag === 'RED' && m.scope === 'Track');
        const ends = m.scope === 'Track' && ['CLEAR', 'GREEN', 'CHEQUERED'].includes(m.flag);

        if (begins && start === null) {
            start = time;
        } else if (ends && start !== null) {
            periods.push([start, time]);
            start = null;
        }
    }
    if (start !== null) periods.push([start, Infinity]);
    return periods;
}

// Map lap_number -> Set of reasons ('lap1' | 'pit' | 'sc') for one driver.
// laps/stints are the raw /laps and /stints responses (stints sorted by stint_number).
export function lapReasons(laps, stints, periods) {
    const reasons = new Map();
    const add = (lapNumber, reason) => {
        if (!reasons.has(lapNumber)) reasons.set(lapNumber, new Set());
        reasons.get(lapNumber).add(reason);
    };
    const byNumber = new Map(laps.map(lap => [lap.lap_number, lap]));

    for (const lap of laps) {
        const n = lap.lap_number;
        if (n === 1) add(n, 'lap1');

        // out-lap, and the lap before it is the in-lap
        if (lap.is_pit_out_lap) {
            add(n, 'pit');
            if (byNumber.has(n - 1)) add(n - 1, 'pit');
        }

        if (lap.date_start && periods.length) {
            const start = Date.parse(lap.date_start);
            const next = byNumber.get(n + 1);
            const end = lap.lap_duration
                ? start + lap.lap_duration * 1000
                : (next && next.date_start ? Date.parse(next.date_start) : start);
            // ignore overlaps under 5s, e.g. a VSC called just as the lap finishes
            const overlaps = ([a, b]) => Math.min(end, b) - Math.max(start, a) > 5000;
            if (periods.some(overlaps)) add(n, 'sc');
        }
    }

    // stint boundaries are pit stops too (catches stops the out-lap flag misses)
    stints.forEach((stint, i) => {
        if (i > 0 && stint.lap_start != null) add(stint.lap_start, 'pit');
        if (i < stints.length - 1 && stint.lap_end != null) add(stint.lap_end, 'pit');
    });

    return reasons;
}

function median(values) {
    if (!values.length) return NaN;
    const sorted = [...values].sort((a, b) => a - b);
    const mid = Math.floor(sorted.length / 2);
    return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

// The enabled auto-filter reasons for lap `lap` ([time, lap_number]), excluding 'slow'.
function baseReasons(data, lap, filters) {
    const reasons = data.lapReasons.get(lap[1]);
    if (!reasons) return [];
    return [...reasons].filter(r => filters[r]);
}

// 107% cutoff per stint, from laps that survive the other enabled filters.
// Call again whenever filters change.
export function computeCutoffs(data, filters) {
    data.cutoffs = data.laptimes.map(stint => {
        const times = stint
            .filter(lap => baseReasons(data, lap, filters).length === 0)
            .map(lap => parseFloat(lap[0]))
            .filter(t => !isNaN(t));
        return median(times) * 1.07;
    });
}

// Whether lap j of stint s is excluded, and why.
// Manual clicks (data.manualOn / data.manualOff) override the automatic filters.
export function lapStatus(data, s, j, filters) {
    const key = `${s}:${j}`;
    if (data.manualOn.has(key)) return { excluded: false, reason: null };
    if (data.manualOff.has(key)) return { excluded: true, reason: 'manual' };

    const lap = data.laptimes[s][j];
    const reasons = baseReasons(data, lap, filters);
    if (filters.slow && parseFloat(lap[0]) > data.cutoffs[s]) reasons.push('slow');

    return reasons.length
        ? { excluded: true, reason: reasons.map(reasonText).join(', ') }
        : { excluded: false, reason: null };
}
