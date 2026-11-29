import { apiRequest } from "./apicall";
import { FILTERS, loadFilterPrefs, saveFilterPrefs, neutralisedPeriods, lapReasons, computeCutoffs, lapStatus } from "./lapfilter";
import { drawTeammateDeltas, clearTeammateDeltas } from "./teammates";
const apiBaseURL = 'https://api.openf1.org/v1';
// const apiBaseURL = 'http://127.0.0.1:8000/v1';
let driverMap = new Map();
let controller = new AbortController();
let teamOrder = [];                 // team names ordered by constructor standings for curYear
const teamOrderCache = new Map();   // year -> team order
let curYear = 2026;
let toggleLabel = document.getElementById('toggleLabel');
let orderby = "Median";
const exportdiv = document.getElementById('export');
const container = document.getElementById('table-container');
const chart = document.getElementById('charts');
const boxDiv = document.getElementById('boxPlot');
const barDiv = document.getElementById('barPlot');
const lineDiv = document.getElementById('linePlot'); 
const loadingScreen = document.getElementById('loading-screen');
const counterDiv = document.getElementById('count');

// Site hit counter (abacus.jasoncameron.dev: free, no key). Local/dev visits
// go to a separate counter so they don't inflate the real one.
const hitCounterKey = location.hostname === 'rakesh-i.github.io' ? 'visits' : 'visits-dev';
fetch(`https://abacus.jasoncameron.dev/hit/rakesh-i-stint-data/${hitCounterKey}`)
    .then(res => res.ok ? res.json() : Promise.reject(res.status))
    .then(({ value }) => {
        counterDiv.textContent = value;
        document.getElementById('counter').style.display = 'block';
    })
    .catch(() => {}); // counter service down: keep it hidden
const deltaBarDiv = document.getElementById('deltaBar');
const deltaLapDiv = document.getElementById('deltaLap');
let filters = loadFilterPrefs();    // automatic lap filters (see lapfilter.js)
let tableSession = null;            // session_key the table's data came from

// Shareable URLs: ?year=2025&meeting=1276&session=9839&drivers=4,81
// The selection from the URL is applied once, as the lists load; any click
// by the user cancels whatever part of it hasn't been applied yet.
let pending = (() => {
    const params = new URLSearchParams(location.search);
    if (!params.has('year')) return null;
    return {
        year: params.get('year'),
        meeting: params.get('meeting'),
        session: params.get('session'),
        drivers: (params.get('drivers') || '').split(',').filter(Boolean),
    };
})();

// Write the current selection to the address bar (without adding history entries).
function syncUrl() {
    if (pending) return; // still applying a selection from the URL
    const year = document.querySelector('.year-container li.choose')?.textContent;
    const meeting = document.querySelector('#race-list li.choose')?.dataset.meeting_key;
    const session = document.querySelector('#session-list li.choose')?.value;
    const params = new URLSearchParams();
    if (year) params.set('year', year);
    if (meeting) params.set('meeting', meeting);
    if (session) params.set('session', session);
    // only link drivers when the table shows the selected session
    if (session && String(session) === String(tableSession) && driverMap.size) {
        params.set('drivers', [...driverMap.values()].map(d => d.num).join(','));
    }
    const query = params.toString().replace(/%2C/g, ','); // keep drivers=4,81 readable
    history.replaceState(null, '', query ? `${location.pathname}?${query}` : location.pathname);
}

// Interactions
function selectYear(event) {
    pending = null;
    const listYears = document.querySelectorAll('.year-container li');
    listYears.forEach(item => item.classList.remove('choose'));
    
    event.target.classList.add('choose');
    curYear = parseInt(event.target.textContent);
    event.target.scrollIntoView({ behavior: 'smooth', block: 'start' });
    fetchMeetings(event.target.textContent);

}

function selectRace(event){
    pending = null;
    const listRaces = document.querySelectorAll('.race-container li');
    listRaces.forEach(item => item.classList.remove('choose'));

    event.target.classList.add('choose');
    event.target.scrollIntoView({ behavior: 'smooth', block: 'start' }); 
    fetchSessions(event.target.dataset.meeting_key);
}

function selectSession(event){
    pending = null;
    const listSession = document.querySelectorAll('.session-container li');
    listSession.forEach(item => item.classList.remove('choose'));

    event.target.classList.add('choose');
    event.target.scrollIntoView({ behavior: 'smooth', block: 'start' });
    showDriverSearch(event.target.value);

}

function selectDriver(event){
    
    const listDriver = document.querySelectorAll('#driver-list li');
    event.target.classList.toggle('choose');
    // searchDriver();
}

// Constructor standings
// Team order from the most recent completed race (or sprint) of `year` that has standings.
// For past seasons this is the final standings. Returns [] if unavailable.
async function fetchTeamOrder(year) {
    if (teamOrderCache.has(year)) return teamOrderCache.get(year);

    let order = [];
    const races = await apiRequest(`${apiBaseURL}/sessions?year=${year}&session_type=Race`, { quiet: true });
    if (races && races.length) {
        const now = new Date();
        const finished = races
            .filter(s => new Date(s.date_end) < now)
            .sort((a, b) => new Date(b.date_end) - new Date(a.date_end));

        // standings can lag behind the session ending, so try a few recent ones
        for (const race of finished.slice(0, 3)) {
            const standings = await apiRequest(`${apiBaseURL}/championship_teams?session_key=${race.session_key}`, { quiet: true });
            if (standings && standings.length) {
                order = [...standings]
                    .sort((a, b) => a.position_current - b.position_current)
                    .map(t => t.team_name);
                break;
            }
        }
    }

    // only cache a final answer for past seasons; the current one can still change
    if (order.length || year < new Date().getFullYear()) {
        teamOrderCache.set(year, order);
    }
    return order;
}

// Sort by constructor standings; teams without standings go last, alphabetically.
function compareTeams(teamA, teamB) {
    const rank = t => {
        const i = teamOrder.indexOf(t);
        return i === -1 ? Infinity : i;
    };
    const diff = rank(teamA) - rank(teamB);
    if (diff !== 0 && !Number.isNaN(diff)) return diff;
    return String(teamA ?? '').localeCompare(String(teamB ?? ''));
}

// Create lists
function createDriverList(data){
    const driverList = document.querySelector('#driver-list');
    driverList.innerHTML = '';
    if (!data) return;

    let array = [...data];
    array.sort((a, b) => compareTeams(a.team_name, b.team_name));
    array.forEach(x=>{
        const driver = document.createElement('li');
        driver.value = x.driver_number;
        driver.dataset.team = x.team_name;
        driver.dataset.team_color = x.team_colour;
        driver.textContent = x.broadcast_name;
        driverList.appendChild(driver);
    });
    const listDriver = document.querySelectorAll('#driver-list li');
    listDriver.forEach(item=>{
        item.addEventListener('click', selectDriver);
    });

    if (pending) {
        const wanted = pending.drivers;
        pending = null;
        let found = 0;
        listDriver.forEach(li => {
            if (wanted.includes(String(li.value))) {
                li.classList.add('choose');
                found++;
            }
        });
        if (found) {
            searchDriver();
            return;
        }
    }
    syncUrl();
}

function createSessionList(data){
    const sessionList = document.querySelector('#session-list');
    sessionList.innerHTML = '';
    document.querySelector('#driver-list').innerHTML = '';
    if (!data) return;
    data.forEach(x=>{
        const session = document.createElement('li');
        session.value = x.session_key;
        session.textContent = x.session_name;
        sessionList.appendChild(session);
    });

    const listSession = document.querySelectorAll('.session-container li');

    listSession.forEach(item=>{
        item.addEventListener('click', selectSession);
    });
    let n = listSession.length;
    let chosen = listSession[n-1];
    if (pending) {
        const fromUrl = [...listSession].find(li => String(li.value) === pending.session);
        if (fromUrl) chosen = fromUrl;
        else pending = null;
    }
    if(chosen){
        chosen.classList.add('choose');
        chosen.scrollIntoView({ behavior: 'smooth', block: 'start' });
        showDriverSearch(chosen.value);
    }
    syncUrl();
}
  
function createRacelist(data) {
    const raceList = document.querySelector('#race-list');
    raceList.innerHTML = '';
    if (!data) return;

    data.forEach(x => {
        const race = document.createElement('li');
        // A country can host several meetings in a season (e.g. three in the USA),
        // so identify races by meeting_key, not country_name.
        race.dataset.meeting_key = x.meeting_key;
        race.textContent = x.meeting_name;

        race.dataset.date_start = x.date_start;
        race.dataset.date_end = x.date_end;

        raceList.appendChild(race);
    });

    const listRaces = document.querySelectorAll('.race-container li');

    listRaces.forEach(item => {
        item.addEventListener('click', selectRace);
    });

    const now = new Date();

    let inProgressRace = null;
    let latestEndedRace = null;

    listRaces.forEach(item => {
        const start = new Date(item.dataset.date_start);
        const end = new Date(item.dataset.date_end);

        if (start <= now && now <= end) {
            inProgressRace = item;
        }

        if (end < now) {
            if (!latestEndedRace || end > new Date(latestEndedRace.dataset.date_end)) {
                latestEndedRace = item;
            }
        }
    });

    let selectedRace = inProgressRace || latestEndedRace;
    if (pending) {
        const fromUrl = [...listRaces].find(li => li.dataset.meeting_key === pending.meeting);
        if (fromUrl) selectedRace = fromUrl;
        else pending = null;
    }

    if (selectedRace) {
        selectedRace.classList.add('choose');
        selectedRace.scrollIntoView({ behavior: 'smooth', block: 'start' });
        fetchSessions(selectedRace.dataset.meeting_key);
    } 
    else if (listRaces.length > 0) {
        listRaces[0].classList.add('choose');
        fetchSessions(listRaces[0].dataset.meeting_key);
    }
    syncUrl();
}

function createYearlist(){
    const listYears = document.querySelectorAll('.year-container li');

    listYears.forEach(item => {
        item.addEventListener('click', selectYear);
    });

    const fromUrl = pending && [...listYears].find(li => li.textContent === pending.year);
    if (pending && !fromUrl) pending = null; // unknown year: fall back to the default
    const year = fromUrl || listYears[0];
    year.classList.add('choose');
    curYear = parseInt(year.textContent);
    year.scrollIntoView({ behavior: 'smooth', block: 'start' });
    fetchMeetings(year.textContent);
}

// API calls and gathering data
// Each list only accepts the response to its latest request, so a slow
// earlier response (e.g. the initial season load) can't overwrite a newer pick.
const latestRequest = { meetings: 0, sessions: 0, drivers: 0 };

async function fetchMeetings(year){
    const req = ++latestRequest.meetings;
    try {
        const [data, order] = await Promise.all([
            apiRequest(`${apiBaseURL}/meetings?year=${year}`),
            fetchTeamOrder(parseInt(year)),
        ]);
        if (req !== latestRequest.meetings) return;
        teamOrder = order;
        createRacelist(data);
    }
    catch (error) {
        console.log(error);
        return null;
    }
}

async function fetchSessions(meetingKey) {
    const req = ++latestRequest.sessions;
    try {
        if (!meetingKey) {
            alert('Please select a race.');
            return;
        }
        let data = await apiRequest(`${apiBaseURL}/sessions?meeting_key=${meetingKey}`);
        if (req !== latestRequest.sessions) return;
        createSessionList(data);

    } catch (error) {
        console.log(error);
        return null;
    }
    
}

async function showDriverSearch(sessionKey) {
    const req = ++latestRequest.drivers;
    try {
         if (!sessionKey) {
            alert('Please select a session.');
            return;
        }
        let data = await apiRequest(`${apiBaseURL}/drivers?session_key=${sessionKey}`);
        if (req !== latestRequest.drivers) return;
        createDriverList(data);

    } catch (error) {
        console.log(error);
        return null;
    }
    
}

async function gatherdata(driver_number, name, team, team_color, signal, periods = []){
    try {
        const stint = [];
        const stinttyre = [];
        const sessionKey = document.querySelector('#session-list li.choose').value;

        const data1 = await apiRequest(`${apiBaseURL}/laps?session_key=${sessionKey}&driver_number=${driver_number}`, { signal });

        const data2 = await apiRequest(`${apiBaseURL}/stints?session_key=${sessionKey}&driver_number=${driver_number}`, { signal });

        if(!data1||!data2){
            throw new Error(`Missing data for driver ${driver_number}`);
        }

        // look laps up by lap_number: the array index is not guaranteed to be lap_number - 1
        const lapsByNumber = new Map(data1.map(lap => [lap.lap_number, lap]));
        data2.sort((a, b) => a.stint_number - b.stint_number);

        for (let i in data2) {
            stint.push([]);
        }
        for (let i in data2) {
            let start = data2[i].lap_start;
            let end = data2[i].lap_end;
            stinttyre.push(data2[i].compound);
            for (let j = start; j <= end; j++) {
                let x = lapsByNumber.get(j);
                if(x==undefined){
                    stint[i].push(['NaN', 'NaN']);
                }
                else if(x.lap_duration===null){
                    stint[i].push(['NaN', x.lap_number]);
                }
                else{
                    stint[i].push([x.lap_duration.toFixed(3), x.lap_number]);
                }         
            }
        }
        
        const sessionType = document.querySelector(".session-container .choose")?.textContent || "";
        if (sessionType.toLowerCase() == "sprint" || sessionType.toLowerCase().includes("race")) {
            let allLaps = [];
            for (let i = 0; i < stint.length; i++) {
                allLaps = allLaps.concat(stint[i]); 
            }
            stint.push(allLaps);
            stinttyre.push("ALL"); 
        }

        // races/sprints start with just the "ALL" column; other sessions show every stint
        const isRace = stinttyre.includes("ALL");
        driverMap.set(`${name}`, {
            laptimes: [...stint],
            tyres: [...stinttyre],
            selected: stinttyre.map(t => isRace ? t === "ALL" : true),
            lapReasons: lapReasons(data1, data2, periods), // lap_number -> auto-filter reasons
            manualOff: new Set(),   // "stint:lapIndex" laps the user clicked off
            manualOn: new Set(),    // auto-excluded laps the user clicked back on
            num: driver_number, 
            team_name: team,
            team_color: team_color
        });
        computeCutoffs(driverMap.get(`${name}`), filters);
        
    } catch (error) {
        console.log(error);
        return null;
    }
}

// Displaying data
//
// State lives in driverMap. Per driver:
//   selected[s]          - whether stint s is shown in the table/charts
//   lapReasons           - lap_number -> automatic filter reasons
//   manualOff / manualOn - "stint:lapIndex" laps the user clicked off / back on
// lapStatus() combines these with the active filters.
// The table and the charts are both drawn from this state.

const teamColor = data => `#${data.team_color || '888888'}`;
const lapKey = (s, j) => `${s}:${j}`;

// One entry per table column. A driver with no stints selected keeps an
// empty placeholder column so their name (and stint menu) stays in the table.
function tableColumns() {
    const cols = [];
    for (const [driver, data] of driverMap) {
        const first = cols.length;
        data.selected.forEach((on, s) => {
            if (on) cols.push({ driver, data, stint: s });
        });
        if (cols.length === first) cols.push({ driver, data, stint: null });
        cols[cols.length - 1].lastOfDriver = true;
    }
    return cols;
}

function stintAverage(data, s) {
    let sum = 0, count = 0;
    data.laptimes[s].forEach((lap, j) => {
        const t = parseFloat(lap[0]);
        if (!lapStatus(data, s, j, filters).excluded && !isNaN(t)) {
            sum += t;
            count++;
        }
    });
    return convertTime(count === 0 ? 0 : (sum / count).toFixed(3));
}

function renderTable() {
    if (driverMap.size === 0) {
        closeStintMenu();
        container.innerHTML = '';
        chart.style.display = 'none';
        exportdiv.style.display = 'none';
        document.getElementById('lap-filters').style.display = 'none';
        return;
    }
    chart.style.display = 'block';
    exportdiv.style.display = 'flex';
    renderFilterBar();

    const cols = tableColumns();
    const borders = (c, i) => [
        i === 0 ? 'border-left' : '',
        c.lastOfDriver ? 'border-right' : '',
    ].join(' ');

    let table = '<table border="1">';

    // Driver names (click to open the stint menu)
    table += '<tr><th class="border-bottom border-right border-left">Driver</th>';
    for (const [driver, data] of driverMap) {
        const span = cols.filter(c => c.driver === driver).length;
        table += `<th class="driver-head border-bottom border-right border-left" data-driver="${encodeURIComponent(driver)}" style="background-color:${teamColor(data)}" colspan="${span}" title="Choose stints">${driver}</th>`;
    }
    table += '</tr>';

    // Tyres
    table += '<tr><th class="border-bottom border-right border-left">Tyre</th>';
    cols.forEach((c, i) => {
        const tyre = c.stint === null ? '' : c.data.tyres[c.stint];
        table += `<th class="${tyre} ${borders(c, i)} border-bottom">${c.stint === null ? '—' : tyre}</th>`;
    });
    table += '</tr>';

    // Laps
    const maxLaps = Math.max(1, ...cols.map(c => c.stint === null ? 0 : c.data.laptimes[c.stint].length));
    for (let j = 0; j < maxLaps; j++) {
        table += '<tr>';
        if (j === 0) table += `<th rowspan="${maxLaps}">Laps</th>`;
        cols.forEach((c, i) => {
            const lap = c.stint === null ? undefined : c.data.laptimes[c.stint][j];
            if (lap === undefined) {
                table += `<td class="${borders(c, i)}"></td>`;
                return;
            }
            const status = lapStatus(c.data, c.stint, j, filters);
            const state = status.excluded ? 'deselected' : 'selected';
            const auto = status.excluded && status.reason !== 'manual';
            const tip = auto ? ` title="Auto-excluded: ${status.reason} (click to include)"` : '';
            table += `<td class="lap ${state}${auto ? ' auto' : ''} ${borders(c, i)}" data-col="${i}" data-lap="${j}"${tip}>${convertTime(lap[0])}</td>`;
        });
        table += '</tr>';
    }

    // Averages
    table += '<tr><th class="border-top">Average</th>';
    cols.forEach((c, i) => {
        const avg = c.stint === null ? '' : stintAverage(c.data, c.stint);
        table += `<td id="avg-${i}" class="${borders(c, i)} border-top">${avg}</td>`;
    });
    table += '</tr></table>';

    container.innerHTML = table;

    container.querySelectorAll('.lap').forEach(cell => {
        cell.addEventListener('click', () => {
            const c = cols[cell.dataset.col];
            const j = parseInt(cell.dataset.lap);
            const key = lapKey(c.stint, j);
            const wasExcluded = lapStatus(c.data, c.stint, j, filters).excluded;
            c.data.manualOn.delete(key);
            c.data.manualOff.delete(key);
            // only record an override when it differs from what the filters say
            const autoExcluded = lapStatus(c.data, c.stint, j, filters).excluded;
            if (wasExcluded && autoExcluded) c.data.manualOn.add(key);
            if (!wasExcluded && !autoExcluded) c.data.manualOff.add(key);
            const now = lapStatus(c.data, c.stint, j, filters);
            const auto = now.excluded && now.reason !== 'manual';
            cell.classList.toggle('selected', !now.excluded);
            cell.classList.toggle('deselected', now.excluded);
            cell.classList.toggle('auto', auto);
            if (auto) cell.title = `Auto-excluded: ${now.reason} (click to include)`;
            else cell.removeAttribute('title');
            updateFilterCount();
            document.getElementById(`avg-${cell.dataset.col}`).textContent = stintAverage(c.data, c.stint);
            updatePlot();
        });
    });

    container.querySelectorAll('.driver-head').forEach(th => {
        th.addEventListener('click', event => {
            event.stopPropagation();
            const driver = decodeURIComponent(th.dataset.driver);
            if (menuDriver === driver) closeStintMenu();
            else openStintMenu(driver);
        });
    });

    // keep an open menu attached to its (re-rendered) header
    if (menuDriver) positionStintMenu();
}

// Stint menu: one floating panel on <body>, so the table's horizontal
// scrolling can't clip it.
const stintMenu = document.createElement('div');
stintMenu.id = 'stint-menu';
stintMenu.hidden = true;
document.body.appendChild(stintMenu);
let menuDriver = null;

function driverHeader(driver) {
    return container.querySelector(`.driver-head[data-driver="${encodeURIComponent(driver)}"]`);
}

function positionStintMenu() {
    const th = driverHeader(menuDriver);
    if (!th) return closeStintMenu();
    const rect = th.getBoundingClientRect();
    const left = Math.min(rect.left, window.innerWidth - stintMenu.offsetWidth - 8);
    stintMenu.style.top = `${rect.bottom + 2}px`;
    stintMenu.style.left = `${Math.max(8, left)}px`;
}

function openStintMenu(driver) {
    const data = driverMap.get(driver);
    if (!data) return;
    menuDriver = driver;
    stintMenu.innerHTML = '';

    const title = document.createElement('div');
    title.className = 'stint-menu-title';
    title.textContent = driver;
    title.style.borderColor = teamColor(data);
    stintMenu.appendChild(title);

    let stintNo = 0;
    data.tyres.forEach((tyre, s) => {
        const row = document.createElement('label');
        row.className = 'stint-menu-row';

        const checkbox = document.createElement('input');
        checkbox.type = 'checkbox';
        checkbox.checked = data.selected[s];
        checkbox.addEventListener('change', () => {
            data.selected[s] = checkbox.checked;
            renderTable();
            updatePlot();
        });

        const laps = data.laptimes[s].length;
        const text = document.createElement('span');
        if (tyre === 'ALL') {
            text.textContent = `All laps (${laps})`;
        } else {
            stintNo++;
            text.innerHTML = `Stint ${stintNo} <span class="tyre-chip ${tyre}">${tyre}</span> ${laps} laps`;
        }

        row.appendChild(checkbox);
        row.appendChild(text);
        stintMenu.appendChild(row);
    });

    const remove = document.createElement('button');
    remove.className = 'del-button';
    remove.textContent = 'REMOVE DRIVER';
    remove.addEventListener('click', () => removeDriver(driver));
    stintMenu.appendChild(remove);

    stintMenu.hidden = false;
    positionStintMenu();
}

function closeStintMenu() {
    menuDriver = null;
    stintMenu.hidden = true;
}

function removeDriver(driver) {
    const data = driverMap.get(driver);
    document.querySelectorAll('#driver-list li').forEach(li => {
        if (String(li.value) === String(data.num)) li.classList.remove('choose');
    });
    driverMap.delete(driver);
    closeStintMenu();
    renderTable();
    if (driverMap.size) updatePlot();
    syncUrl();
}

document.addEventListener('click', event => {
    if (menuDriver && !stintMenu.contains(event.target)) closeStintMenu();
});
document.addEventListener('keydown', event => {
    if (event.key === 'Escape') closeStintMenu();
});
window.addEventListener('resize', () => { if (menuDriver) positionStintMenu(); });
window.addEventListener('scroll', () => { if (menuDriver) positionStintMenu(); }, true);

// Width follows the page; height is square on narrow screens, 16:9 on wide ones.
function plotSize() {
    const width = boxDiv.clientWidth || document.querySelector('.selection').clientWidth;
    const height = width < 1080 ? width : width / 1.777;
    return { width, height };
}

function updatePlot() {
    const { width: x, height: y } = plotSize();

    // selected stints, minus laps the user clicked off
    let stintmap = new Map();
    for (const [driver, data] of driverMap) {
        const laptimes = [];
        const tyres = [];
        data.selected.forEach((on, s) => {
            if (!on) return;
            laptimes.push(data.laptimes[s].filter((_, j) => !lapStatus(data, s, j, filters).excluded));
            tyres.push(data.tyres[s]);
        });
        if (laptimes.length) {
            stintmap.set(driver, { laptimes, tyres, teamColor: teamColor(data), team_name: data.team_name });
        }
    }

    let traces = [];
    let traceData = [];

    stintmap.forEach((data, driver) => {
        let tyreCount = {};

        data.laptimes.forEach((stint, index) => {
            let filteredLaps = removeOutliers(stint);
            let y = filteredLaps.map(item=>item[0]);
            let median = getMedian(y);
            let mean = getMean(y);
            let tyre = data.tyres[index].slice(0, 3).toUpperCase();
            let lastName = driver.split(" ").pop().slice(0, 3).toUpperCase();

            if (!tyreCount[tyre]) {
                tyreCount[tyre] = 1;
            } else {
                tyreCount[tyre]++;
                tyre += ` (${tyreCount[tyre]})`; 
            }
            if(mean!=-1&&median!==-1){
                traceData.push({
                    median: median,
                    mean: mean, 
                    trace: {
                        y: y,
                        type: "box",
                        boxpoints: false,
                        name: tyre==='ALL'?`${lastName}`:`${lastName}-${tyre}`,
                        marker: { color: 'white'},
                        fillcolor:data.teamColor,
                        outliercolor: data.teamColor,
                        jitter: 0.5,
                        whiskerwidth: 0.2,
                        line: { width: 2 },
                        boxpoints: 'suspectedoutliers',
                        boxmean:(orderby=='Mean')?true:false
                    }
                });
            }
            
        });
    });
    
    if(orderby=='Mean'){
        traceData.sort((a, b) => a.mean - b.mean);
    }
    else{
        traceData.sort((a, b) => a.median - b.median);
    }
    
    traces = traceData.map(item => item.trace);
    const now = new Date();
    const timestamp = now.toISOString().replace(/[-T:.Z]/g, "").slice(3, 14);
    let config = {
        responsive: true,
        toImageButtonOptions: {
          format: 'png', // one of png, svg, jpeg, webp
          filename: `plot_${timestamp}`,
          height: 800,
          width: 1080,
          scale:1
        }
    };

    let layout1 = {
        title :{
            text: `Race Pace Sorted by ${orderby}`
        },
        xaxis:{
            tickangle: -90,
            automargin: true,      // grow the bottom margin to fit rotated driver names
            showline: true,        // show the axis line
            linecolor: 'white',      // axis line color
            linewidth: 2,          // thickness of axis line
            tickcolor:  'rgb(50, 50, 50)',  
            
        },
        yaxis: { 
            title:{
                text : "LAP TIME"
            },
            // autorange: true,
            automargin: true,      // keep the axis title clear of the tick labels
            showgrid: true,
            gridcolor: 'rgb(50, 50, 50)',
            gridwidth: 1,
            showline: true,        // show the axis line
            linecolor: 'white',      // axis line color
            linewidth: 2,          // thickness of axis line
            tickcolor:  'rgb(50, 50, 50)',  
            // scaleanchor: "x",
            
        },
        margin: {
            l: 50,
            r: 30,
            // b: 65,
            // t: 65
        },
        paper_bgcolor: "rgb(0,0,0)",
        plot_bgcolor: "rgb(0,0,0)",
        showlegend: false,
        font: {
            color: '#ffffff',
            size: 16 
        },
        modebar: {
            remove: 'lasso2dp',
            orientation: 'v'
        },
        height: y,
        width: x,
    };

    if (traceData.length === 0) {
        // every lap deselected: clear the charts instead of crashing on traceData[0]
        [boxDiv, barDiv, lineDiv].forEach(div => Plotly.purge(div));
        clearTeammateDeltas();
        return;
    }

    // bar graph
    let first = (orderby=="Mean")?traceData[0].mean:traceData[0].median;
    let bar = [
        {
            y: (orderby=="Mean")?traceData.map(item=>item.mean/first*100-100):traceData.map(item=>item.median/first*100-100),

            x: traceData.map(item=>item.trace.name),
            text: (orderby=="Mean")?traceData.map(item=>(item.mean/first*100-100).toFixed(3)+"%"):traceData.map(item=>(item.median/first*100-100).toFixed(3)+"%"),
            marker:{
                color: traceData.map(item=>item.trace.fillcolor),
            },
            type: 'bar',
            textposition: "outside",
            textfont : {
                size: 16,
                weight: 700
                
            },
            textangle: "-90",
            cliponaxis: false
        }
    ];

    let layout2 = {
        title :{
            text: `Deficit to the leader Sorted by ${orderby}`
        },
        xaxis:{
            tickangle: -90,
            automargin: true,
            showline: true,        // show the axis line
            linecolor: 'white',      // axis line color
            linewidth: 2,          // thickness of axis line
            tickcolor:  'rgb(50, 50, 50)',  
        },
        yaxis: { 
            title:{
                text : "SLOWER ===>"
            },
            autorange: true, 
            showgrid: true,
            gridcolor: 'rgb(50, 50, 50)',
            gridwidth: 1,
            automargin: true,
            showline: true,        // show the axis line
            linecolor: 'white',      // axis line color
            linewidth: 2,          // thickness of axis line
            tickcolor:  'rgb(50, 50, 50)',  
         },
        margin: {
            l: 50,
            r: 30,
            // b: 65,
            // t: 65
        },
        paper_bgcolor: "rgb(0,0,0)",
        plot_bgcolor: "rgb(0,0,0)",
        showlegend: false,
        font: {
            color: '#ffffff',
            size: 16 
        },
        modebar: {
            remove: 'lasso',
            orientation: 'v'
        },
        height: y,
        width: x,
        
    };

    // Line chart
    let layout3 = {
        title :{
            text: `Race Progression`
        },
        xaxis:{
            // tickangle: 90,
            dtick: 5,
            showline: true,        // show the axis line
            linecolor: 'white',      // axis line color
            linewidth: 2,          // thickness of axis line
            tickcolor:  'rgb(50, 50, 50)',  
        },
        yaxis: { 
            title:{
                text : "LAP TIME"
            },
            autorange: true, 
            showgrid: true,
            gridcolor: 'rgb(50, 50, 50)',
            gridwidth: 1,
            showline: true,        // show the axis line
            linecolor: 'white',      // axis line color
            linewidth: 2,          // thickness of axis line
            tickcolor:  'rgb(50, 50, 50)',  
         },
        margin: {
            l: 50,
            r: 30,
            // b: 65,
            // t: 65
        },
        paper_bgcolor: "rgb(0,0,0)",
        plot_bgcolor: "rgb(0,0,0)",
        font: {
            color: '#ffffff',
            size: 16 
        },
        modebar: {
            remove: 'lasso2dp',
            orientation: 'v'
        },
        legend: {"orientation": "h"},
        height: y,
        width: x,
    };

    let linetraces = [];
    let colorCount = {};
    stintmap.forEach((data, driver) => {
        let color = data.teamColor;
        if (!colorCount[color]) {
            colorCount[color] = 1;
        } else {
            colorCount[color]++; 
        }
        data.laptimes.forEach((stint, index) => {
            let filteredLaps = removeOutliers(stint);
            let y = filteredLaps.map(item=>item[0]);
            let x = filteredLaps.map(item=>item[1]);
            let lastName = driver.split(" ").pop().slice(0, 3).toUpperCase();

            linetraces.push ({
                y: y,
                x: x,
                type: "scatter",
                name: `${lastName}`,
                marker: { color: data.teamColor, size: 2 },
                line: { 
                    dash: (colorCount[data.teamColor]===1)?'solid':'dot',
                    width: 2 
                },
            });
        });
    });


    Plotly.newPlot("boxPlot", traces, layout1, config);
    Plotly.newPlot("barPlot", bar, layout2, config);
    Plotly.newPlot("linePlot", linetraces, layout3, config);

    drawTeammateDeltas(stintmap, {
        orderby,
        isRace: [...driverMap.values()].some(d => d.tyres.includes('ALL')),
        size: { width: x, height: y },
        config,
    });
}

function debounce(func, delay) {
    let timeout;
    return function(...args) {
        clearTimeout(timeout);
        timeout = setTimeout(() => func.apply(this, args), delay);
    };
}

// Registered once (it used to be re-added on every updatePlot call).
window.addEventListener("resize", debounce(function() {
    if (chart.style.display === 'none') return;
    const { width, height } = plotSize();
    [boxDiv, barDiv, lineDiv, deltaBarDiv, deltaLapDiv].forEach(div => {
        if (div.data) Plotly.relayout(div, { width, height });
    });
}, 200));

function convertTime(sss_mmm) {
    if(!sss_mmm){
        return '';
    }
    let [seconds, milliseconds] = sss_mmm.split('.');

    seconds = parseInt(seconds, 10);
    
    let minutes = Math.floor(seconds / 60);
    let remainingSeconds = seconds % 60;

    if(milliseconds==undefined|| Number.isNaN(minutes)|| Number.isNaN(remainingSeconds)){
        return 'NaN';
    }
    
    let formattedTime = `${String(minutes).padStart(1, '0')}:${String(remainingSeconds).padStart(2, '0')}.${milliseconds}`;
    
    return formattedTime;
}

function exportToExcel() {
    try {
        const table = document.querySelector('table');
        const wb = XLSX.utils.table_to_book(table, {sheet: "Sheet1"});
        XLSX.writeFile(wb, 'stint_data.xlsx');
    } catch (error) {
        console.log(error);
    }
    
}

async function searchDriver(){
    try{
        controller.abort();
        controller = new AbortController();
        const signal = controller.signal;
        loadingScreen.style.display = 'flex';
        const container = document.getElementById('table-container');
        container.innerHTML = '';
        const chart = document.getElementById('charts');
        chart.style.display = "none";
        const exportdiv = document.getElementById('export');
        exportdiv.style.display = 'none';
        driverMap.clear();
        const selectedDriver = document.querySelectorAll('#driver-list .choose');
        if(selectedDriver.length!=0){
            document.getElementById('selectall').classList.add('clicked');
            document.getElementById('selectall').textContent = 'UNSELECT ALL';
        }
        if(selectedDriver.length==0){
            document.getElementById('selectall').classList.remove('clicked');
            document.getElementById('selectall').textContent = 'SELECT ALL';
        }
        const sessionKey = document.querySelector('#session-list li.choose')?.value;
        let periods = [];
        if (selectedDriver.length) {
            const messages = await apiRequest(`${apiBaseURL}/race_control?session_key=${sessionKey}`, { signal, quiet: true });
            if (signal.aborted) return;
            periods = neutralisedPeriods(messages);
        }
        for (let i = 0; i < selectedDriver.length; i++) {
            const element = selectedDriver[i];
            await gatherdata(element.value, element.textContent, element.dataset.team, element.dataset.team_color, signal, periods);
            // a newer search started: stop, so this one can't overwrite its results
            if (signal.aborted) return;
        }
        loadingScreen.style.display = 'none';
        driverMap = new Map([...driverMap].sort((a, b) => compareTeams(a[1].team_name, b[1].team_name)));
        tableSession = sessionKey;
        closeStintMenu();
        renderTable();
        if (driverMap.size) updatePlot();
        syncUrl();
        }
    catch(error){
        console.log(error);
        loadingScreen.style.display = 'none';
    }
    
}

function getMedian(arr) {
    let sorted = [...arr].filter(v => v !== 'NaN' && !isNaN(v)).map(v => parseFloat(v)).sort((a, b) => a - b);
    if(sorted.length<1){
        return -1;
    }
    let mid = Math.floor(sorted.length / 2);
    return sorted.length % 2 !== 0 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function getMean(arr){
    let sorted = [...arr].filter(v => v !== 'NaN' && !isNaN(v)).map(v => parseFloat(v)).sort((a, b) => a - b);
    if(sorted.length<1){
        return -1;
    }
    let sum = 0;
    for(let i=0; i<sorted.length; i++){
        sum+=sorted[i];
    }
    return sum/sorted.length;
}

function removeOutliers(data) {
    let cleanedData = data.filter(val => val[0] !== 'NaN' && !isNaN(val[0])).map(val => [parseFloat(val[0]), parseInt(val[1])]); 
    return cleanedData;
}

// Lap filter bar
function renderFilterBar() {
    const bar = document.getElementById('lap-filters');
    bar.style.display = 'flex';
    if (bar.childElementCount) return updateFilterCount();

    const title = document.createElement('span');
    title.className = 'filters-title';
    title.textContent = 'AUTO-EXCLUDE';
    bar.appendChild(title);

    FILTERS.forEach(f => {
        const label = document.createElement('label');
        const checkbox = document.createElement('input');
        checkbox.type = 'checkbox';
        checkbox.checked = !!filters[f.id];
        checkbox.addEventListener('change', () => {
            filters = { ...filters, [f.id]: checkbox.checked };
            saveFilterPrefs(filters);
            for (const data of driverMap.values()) computeCutoffs(data, filters);
            renderTable();
            updatePlot();
        });
        label.appendChild(checkbox);
        label.append(` ${f.label}`);
        bar.appendChild(label);
    });

    const count = document.createElement('span');
    count.id = 'filter-count';
    bar.appendChild(count);
    updateFilterCount();
}

// "N laps excluded" counts laps in the shown stints (the ALL column counted once)
function updateFilterCount() {
    let excluded = 0;
    for (const data of driverMap.values()) {
        const seen = new Set();
        data.selected.forEach((on, s) => {
            if (!on) return;
            data.laptimes[s].forEach((lap, j) => {
                if (seen.has(lap[1])) return;
                seen.add(lap[1]);
                if (lapStatus(data, s, j, filters).excluded) excluded++;
            });
        });
    }
    document.getElementById('filter-count').textContent =
        `${excluded} lap${excluded === 1 ? '' : 's'} excluded · click a lap to include/exclude it`;
}

document.getElementById('copy-link').addEventListener('click', function () {
    syncUrl();
    const done = text => {
        this.textContent = text;
        setTimeout(() => { this.textContent = 'Copy link'; }, 1500);
    };
    navigator.clipboard.writeText(location.href).then(() => done('Copied!'), () => done('Copy failed'));
});

// Buttons
document.getElementById('screenshot-btn').addEventListener('click', function() {
    const tableContainer = document.getElementById('table-container');
    
    html2canvas(tableContainer).then(function(canvas) {    
        let link = document.createElement('a');
        link.href = canvas.toDataURL();  
        link.download = 'screenshot.png';  
        link.click();  
    });
});

document.getElementById('selectall').addEventListener('click', function(){
    if(this.classList.contains('clicked')){
        this.classList.remove('clicked');
        const listDriver = document.querySelectorAll('#driver-list li');
        listDriver.forEach(item=> item.classList.remove('choose'));
        this.textContent = 'SELECT ALL';
        searchDriver();
    }
    else{
        loadingScreen.style.display = 'flex';
        this.classList.add('clicked');
        const listDriver = document.querySelectorAll('#driver-list li');
        listDriver.forEach(item=> item.classList.add('choose'));
        this.textContent = 'UNSELECT ALL';
        searchDriver();
    }
});

let isMedianSort = true; // Default OFF state

document.getElementById('toggleSwitch').addEventListener("change", function(){
    isMedianSort = !isMedianSort;
    toggleLabel.textContent = isMedianSort ? "Median" : "Mean";
    orderby = isMedianSort ? "Median" : "Mean";
    updatePlot();
})

document.getElementById("searchButton").addEventListener("click", searchDriver);
document.getElementById('export-but').addEventListener('click', exportToExcel);


createYearlist();

