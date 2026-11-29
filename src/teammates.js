// Teammate delta charts: compares the two drivers of each team using the laps
// currently included in the table (selected stints, minus excluded laps).

const shortName = driver => driver.split(' ').pop().slice(0, 3).toUpperCase();

function median(values) {
    const sorted = [...values].sort((a, b) => a - b);
    const mid = Math.floor(sorted.length / 2);
    return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

const mean = values => values.reduce((sum, v) => sum + v, 0) / values.length;

// lap_number -> time for one driver, merged across selected stints
// (the ALL column repeats the other stints' laps, so de-duplicate by lap number)
function lapsByNumber(laptimes) {
    const laps = new Map();
    for (const stint of laptimes) {
        for (const [time, lapNumber] of stint) {
            const t = parseFloat(time);
            const n = parseInt(lapNumber);
            if (!isNaN(t) && !isNaN(n)) laps.set(n, t);
        }
    }
    return laps;
}

// Pairs of teammates, in table (constructor standings) order.
// stintmap: driver -> { laptimes, teamColor, team_name }
function teammatePairs(stintmap, stat) {
    const teams = new Map();
    for (const [driver, data] of stintmap) {
        const laps = lapsByNumber(data.laptimes);
        if (!laps.size) continue;
        if (!teams.has(data.team_name)) teams.set(data.team_name, []);
        teams.get(data.team_name).push({
            driver,
            name: shortName(driver),
            color: data.teamColor,
            laps,
            pace: stat([...laps.values()]),
        });
    }

    const pairs = [];
    for (const [team, drivers] of teams) {
        if (drivers.length < 2) continue;
        // faster driver first
        const [a, b] = drivers.slice(0, 2).sort((x, y) => x.pace - y.pace);
        pairs.push({ team, a, b, gap: b.pace - a.pace });
    }
    return pairs;
}

function darkLayout(title, yTitle, size) {
    const axis = {
        showline: true,
        linecolor: 'white',
        linewidth: 2,
        tickcolor: 'rgb(50, 50, 50)',
        automargin: true,
    };
    return {
        title: { text: title },
        xaxis: { ...axis },
        yaxis: { ...axis, title: { text: yTitle }, showgrid: true, gridcolor: 'rgb(50, 50, 50)', gridwidth: 1, zeroline: true, zerolinecolor: 'white' },
        margin: { l: 50, r: 30 },
        paper_bgcolor: 'rgb(0,0,0)',
        plot_bgcolor: 'rgb(0,0,0)',
        font: { color: '#ffffff', size: 16 },
        modebar: { orientation: 'v' },
        width: size.width,
        height: size.height,
    };
}

// Draws into #deltaBar (gap per team) and, for races, #deltaLap (gap lap by lap).
export function drawTeammateDeltas(stintmap, { orderby, isRace, size, config }) {
    const note = document.getElementById('teammate-note');
    const barDiv = document.getElementById('deltaBar');
    const lapDiv = document.getElementById('deltaLap');
    const stat = orderby === 'Mean' ? mean : median;
    const pairs = teammatePairs(stintmap, stat);

    if (!pairs.length) {
        note.textContent = 'Add both drivers of a team to see the teammate comparison.';
        note.style.display = 'block';
        Plotly.purge(barDiv);
        Plotly.purge(lapDiv);
        return;
    }
    note.style.display = 'none';

    // Gap per team (slower driver's deficit to the faster one)
    const bar = [{
        type: 'bar',
        x: pairs.map(p => `${p.a.name} v ${p.b.name}`),
        y: pairs.map(p => p.gap),
        text: pairs.map(p => `${p.a.name} +${p.gap.toFixed(3)}s`),
        textposition: 'outside',
        textangle: -90,
        cliponaxis: false,
        marker: { color: pairs.map(p => p.a.color) },
        hovertemplate: pairs.map(p =>
            `${p.team}<br>${p.a.name} ${p.a.pace.toFixed(3)}s<br>${p.b.name} ${p.b.pace.toFixed(3)}s<br>gap ${p.gap.toFixed(3)}s<extra></extra>`),
    }];
    const barLayout = darkLayout(`Teammate gap (${orderby.toLowerCase()} of included laps)`, 'GAP (s)', size);
    barLayout.xaxis.tickangle = -90;
    barLayout.showlegend = false;
    Plotly.newPlot(barDiv, bar, barLayout, config);

    // Lap by lap: only meaningful in races, where lap N is the same lap for both drivers
    if (!isRace) {
        Plotly.purge(lapDiv);
        lapDiv.style.display = 'none';
        return;
    }
    lapDiv.style.display = 'block';

    const lines = pairs.map(p => {
        const common = [...p.a.laps.keys()].filter(n => p.b.laps.has(n)).sort((x, y) => x - y);
        return {
            type: 'scatter',
            mode: 'lines+markers',
            name: `${p.b.name} − ${p.a.name}`,
            x: common,
            y: common.map(n => p.b.laps.get(n) - p.a.laps.get(n)),
            line: { color: p.a.color, width: 2 },
            marker: { size: 4 },
            hovertemplate: `Lap %{x}<br>${p.b.name} − ${p.a.name}: %{y:.3f}s<extra></extra>`,
        };
    });
    const lapLayout = darkLayout('Teammate gap per lap (above 0: second driver slower)', 'GAP (s)', size);
    lapLayout.xaxis.dtick = 5;
    lapLayout.xaxis.title = { text: 'LAP' };
    lapLayout.legend = { orientation: 'h' };
    Plotly.newPlot(lapDiv, lines, lapLayout, config);
}

export function clearTeammateDeltas() {
    Plotly.purge(document.getElementById('deltaBar'));
    Plotly.purge(document.getElementById('deltaLap'));
}
