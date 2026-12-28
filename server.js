const express = require('express');
const path = require('path');
const cors = require('cors');
const { google } = require('googleapis');

const app = express();
const PORT = process.env.PORT || 3000;

// Middleware
app.use(cors());
app.use(express.json());
app.use(express.static('public'));

// Google Sheets configuration
const SHEET_ID = '1xEM31bGm3TH564wIxlgPS4f4BfEgk4dsPSpyxwZE_rY';

// Initialize Google Sheets API
let sheets;

async function initializeGoogleSheets() {
    try {
        let auth;

        // Try multiple methods to load credentials
        if (process.env.GOOGLE_CREDENTIALS_BASE64) {
            // Method 1: Base64 encoded (most reliable)
            const decoded = Buffer.from(process.env.GOOGLE_CREDENTIALS_BASE64, 'base64').toString('utf8');
            const credentials = JSON.parse(decoded);
            auth = new google.auth.GoogleAuth({
                credentials: credentials,
                scopes: ['https://www.googleapis.com/auth/spreadsheets'],
            });
        } else if (process.env.GOOGLE_CREDENTIALS_JSON) {
            // Method 2: JSON string (try to fix newlines)
            const credentials = JSON.parse(process.env.GOOGLE_CREDENTIALS_JSON);
            if (credentials.private_key) {
                credentials.private_key = credentials.private_key.replace(/\\n/g, '\n');
            }
            auth = new google.auth.GoogleAuth({
                credentials: credentials,
                scopes: ['https://www.googleapis.com/auth/spreadsheets'],
            });
        } else {
            // Method 3: Local file (development)
            auth = new google.auth.GoogleAuth({
                keyFile: './google-credentials.json',
                scopes: ['https://www.googleapis.com/auth/spreadsheets'],
            });
        }

        const authClient = await auth.getClient();
        sheets = google.sheets({ version: 'v4', auth: authClient });

        console.log('✅ Google Sheets API initialized');

        // Initialize sheet headers if empty
        await initializeSheetHeaders();
    } catch (error) {
        console.error('❌ Error initializing Google Sheets:', error.message);
        throw error;
    }
}

// Initialize sheet with headers if needed
async function initializeSheetHeaders() {
    try {
        const response = await sheets.spreadsheets.values.get({
            spreadsheetId: SHEET_ID,
            range: 'A1:D1',
        });

        // If first row is empty, add headers
        if (!response.data.values || response.data.values.length === 0) {
            await sheets.spreadsheets.values.update({
                spreadsheetId: SHEET_ID,
                range: 'A1:D1',
                valueInputOption: 'RAW',
                resource: {
                    values: [['Timestamp', 'Event', 'Name', 'Plus Ones']]
                }
            });
            console.log('✅ Sheet headers initialized');
        }
    } catch (error) {
        console.error('Error initializing headers:', error.message);
    }
}

// Add RSVP to Google Sheet
async function addRSVPToSheet(eventId, name, plusOnes) {
    try {
        const timestamp = new Date().toISOString();
        const values = [[timestamp, eventId, name, plusOnes || 0]];

        console.log('📝 Attempting to add RSVP:', {
            timestamp,
            eventId,
            name,
            plusOnes,
            valuesArray: values
        });

        const response = await sheets.spreadsheets.values.append({
            spreadsheetId: SHEET_ID,
            range: 'A:D',
            valueInputOption: 'RAW',
            resource: { values }
        });

        console.log('✅ RSVP added successfully:', response.data);

        return { success: true };
    } catch (error) {
        console.error('❌ Error adding RSVP:', error.message);
        console.error('Full error:', error);
        throw error;
    }
}

// Get RSVPs for a specific event
async function getRSVPsForEvent(eventId) {
    try {
        const response = await sheets.spreadsheets.values.get({
            spreadsheetId: SHEET_ID,
            range: 'A:D',
        });

        const rows = response.data.values || [];

        // Skip header row and filter by event
        const rsvps = rows.slice(1)
            .filter(row => row[1] === eventId)
            .map((row, index) => ({
                id: index + 1,
                name: row[2] || '',
                plus_ones: parseInt(row[3]) || 0
            }));

        return rsvps;
    } catch (error) {
        console.error('Error getting RSVPs:', error.message);
        throw error;
    }
}

// Get all RSVPs
async function getAllRSVPs() {
    try {
        const response = await sheets.spreadsheets.values.get({
            spreadsheetId: SHEET_ID,
            range: 'A:D',
        });

        const rows = response.data.values || [];

        // Skip header row
        const rsvps = rows.slice(1).map((row, index) => ({
            id: index + 1,
            created_at: row[0] || '',
            event_id: row[1] || '',
            name: row[2] || '',
            plus_ones: parseInt(row[3]) || 0
        }));

        return rsvps;
    } catch (error) {
        console.error('Error getting all RSVPs:', error.message);
        throw error;
    }
}

// NYE 2027 guest list. A separate tab preserves the legacy RSVP and summary columns.
const NYE_TAB = 'NYE 2027';
const NYE_EVENTS = new Set(['nye-2027-pre', 'nye-2027-party']);
const NYE_DISHES = new Set(['starter', 'main', 'dessert']);
const NYE_RSVP_OPEN = false;
let nyeTabPromise;
let nyeTabReady = false;

async function ensureNyeTab() {
    if (!nyeTabPromise) {
        nyeTabPromise = (async () => {
            const meta = await sheets.spreadsheets.get({
                spreadsheetId: SHEET_ID, fields: 'sheets.properties.title'
            });
            if (!(meta.data.sheets || []).some(s => s.properties?.title === NYE_TAB)) {
                await sheets.spreadsheets.batchUpdate({
                    spreadsheetId: SHEET_ID,
                    resource: { requests: [{ addSheet: { properties: { title: NYE_TAB } } }] }
                });
            }
            const headers = [['Timestamp', 'Event', 'Name', 'Plus Ones', 'Dish', 'Email', 'Who Invited You']];
            const existing = await sheets.spreadsheets.values.get({
                spreadsheetId: SHEET_ID, range: "'NYE 2027'!A1:G1"
            });
            if (JSON.stringify(existing.data.values?.[0] || []) !== JSON.stringify(headers[0])) {
                await sheets.spreadsheets.values.update({
                    spreadsheetId: SHEET_ID, range: "'NYE 2027'!A1:G1",
                    valueInputOption: 'RAW',
                    resource: { values: headers }
                });
            }
            nyeTabReady = true;
        })().catch(error => { nyeTabPromise = undefined; nyeTabReady = false; throw error; });
    }
    return nyeTabPromise;
}

async function addNyeRSVP(eventId, name, plusOnes, dishCategory, email, invitedBy) {
    await ensureNyeTab();
    await sheets.spreadsheets.values.append({
        spreadsheetId: SHEET_ID,
        range: "'NYE 2027'!A:G",
        valueInputOption: 'RAW',
        insertDataOption: 'INSERT_ROWS',
        resource: { values: [[new Date().toISOString(), eventId, name, plusOnes, dishCategory || '', email, invitedBy]] }
    });
}

// API Routes

// Get all RSVPs for an event
app.get('/api/rsvps/:eventId', async (req, res) => {
    try {
        const { eventId } = req.params;
        const attendees = await getRSVPsForEvent(eventId);
        res.json({ attendees });
    } catch (error) {
        res.status(500).json({ error: 'Failed to fetch RSVPs' });
    }
});

// Add RSVP
app.post('/api/rsvps', async (req, res) => {
    try {
        const { eventId, name, plusOnes, dishCategory, email, invitedBy } = req.body || {};

        if (NYE_EVENTS.has(eventId)) {
            if (!NYE_RSVP_OPEN) {
                return res.status(403).json({ error: 'Guestlist closed' });
            }
            const cleanName = typeof name === 'string' ? name.trim() : '';
            const cleanEmail = typeof email === 'string' ? email.trim() : '';
            const cleanInvitedBy = typeof invitedBy === 'string' ? invitedBy.trim() : '';
            const guests = Number(plusOnes ?? 0);
            if (!cleanName || cleanName.length > 120 || !Number.isInteger(guests) || guests < 0 || guests > 20) {
                return res.status(400).json({ error: 'Invalid name or guest count' });
            }
            if (!cleanEmail || cleanEmail.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
                return res.status(400).json({ error: 'Invalid email' });
            }
            if (!cleanInvitedBy || cleanInvitedBy.length > 120) {
                return res.status(400).json({ error: 'Please tell us who invited you' });
            }
            if (eventId === 'nye-2027-pre' && !NYE_DISHES.has(dishCategory)) {
                return res.status(400).json({ error: 'Select a dish category' });
            }
            await addNyeRSVP(eventId, cleanName, guests, eventId === 'nye-2027-pre' ? dishCategory : '', cleanEmail, cleanInvitedBy);
            return res.json({ success: true, message: 'RSVP added successfully' });
        }

        console.log('📨 Received RSVP request:', {
            eventId,
            name,
            plusOnes,
            body: req.body
        });

        if (!eventId || !name) {
            console.log('❌ Missing required fields:', { eventId, name });
            return res.status(400).json({ error: 'Missing required fields' });
        }

        await addRSVPToSheet(eventId, name, plusOnes);

        console.log('✅ RSVP processed successfully');

        res.json({
            success: true,
            message: 'RSVP added successfully'
        });
    } catch (error) {
        console.error('❌ Error processing RSVP:', error);
        res.status(500).json({ error: 'Failed to add RSVP' });
    }
});

// Get all RSVPs (for admin view)
app.get('/api/admin/rsvps', async (req, res) => {
    try {
        const rsvps = await getAllRSVPs();
        res.json({ rsvps });
    } catch (error) {
        res.status(500).json({ error: 'Failed to fetch RSVPs' });
    }
});

// Health check
app.get('/health', (req, res) => {
    res.json({
        status: 'ok',
        timestamp: new Date().toISOString(),
        storage: 'Google Sheets',
        nyeRsvpReady: nyeTabReady
    });
});

// CV page
app.get('/cv', (req, res) => {
    res.sendFile(path.join(__dirname, 'public', 'cv.html'));
});

// ---------------------------------------------------------------------------
// KaDeWe date review — own tab "KaDeWe" in the same spreadsheet, read-only results via secret link
// ---------------------------------------------------------------------------
const crypto = require('crypto');
const KADEWE_TAB = 'KaDeWe';
// sha256 of the secret results token; the token itself is not in this repo
const KADEWE_TOKEN_SHA256 = '8b02d1d890d6e3457d46f31c571f17652f8ba70176c0d2e1fb102cbe26e23f61';
const KADEWE_FIELDS = [
    ['cafe_coffee', 'Café · Coffee'], ['cafe_cake', 'Café · Cake'], ['cafe_sofa', 'Café · Sofa'],
    ['cafe_lap', 'Café · Regrets not taking the lap dance'], ['cafe_improve', 'Café · Missing for the fairy tale'], ['cafe_note', 'Café · Notes'],
    ['porz_design', 'Porzellan · Design'], ['porz_craft', 'Porzellan · Craft'], ['porz_company', 'Porzellan · In-store design'],
    ['porz_buy', 'Porzellan · Should we have bought something'], ['porz_steal', 'Porzellan · Should we have stolen something'],
    ['porz_figure', 'Porzellan · The date as porcelain or glass'], ['porz_note', 'Porzellan · Notes'],
    ['ramen_food', 'Ramen · Food'], ['ramen_conversation', 'Ramen · Conversation'],
    ['ramen_pleaser', 'Ramen · Homemade wontons too much of a pleaser'], ['ramen_kcal', 'Ramen · Calories'], ['ramen_note', 'Ramen · Notes'],
    ['ov_cute', 'Overall · Cute'], ['ov_cringe', 'Overall · Cringe'], ['ov_hot', 'Overall · Hot'], ['note', 'Overall · Notes'],
    ['regrets', 'Regrets'], ['wishes', 'Wishes'], ['golden', 'Golden moments']
];
let kadeweTabReady = false;

async function ensureKadeweTab() {
    if (kadeweTabReady) return;
    const meta = await sheets.spreadsheets.get({ spreadsheetId: SHEET_ID, fields: 'sheets.properties.title' });
    const exists = (meta.data.sheets || []).some(s => s.properties && s.properties.title === KADEWE_TAB);
    if (!exists) {
        await sheets.spreadsheets.batchUpdate({
            spreadsheetId: SHEET_ID,
            resource: { requests: [{ addSheet: { properties: { title: KADEWE_TAB } } }] }
        });
        await sheets.spreadsheets.values.update({
            spreadsheetId: SHEET_ID,
            range: `${KADEWE_TAB}!A1`,
            valueInputOption: 'RAW',
            resource: { values: [['Time', 'Test', 'Name', ...KADEWE_FIELDS.map(f => f[1]), 'Data (JSON)']] }
        });
        console.log('✅ KaDeWe tab created');
    }
    kadeweTabReady = true;
}

function cleanKadeweReview(input) {
    const out = {};
    if (!input || typeof input !== 'object') return out;
    for (const [key] of KADEWE_FIELDS) {
        const v = input[key];
        if (typeof v === 'number' && Number.isFinite(v) && v > 0) out[key] = Math.max(0, Math.min(5, Math.round(v)));
        else if (typeof v === 'string' && v.trim()) out[key] = v.trim().slice(0, 5000);
    }
    return out;
}

function kadeweTokenOk(token) {
    if (typeof token !== 'string' || !token) return false;
    const a = Buffer.from(crypto.createHash('sha256').update(token).digest('hex'));
    const b = Buffer.from(KADEWE_TOKEN_SHA256);
    return a.length === b.length && crypto.timingSafeEqual(a, b);
}

app.post('/api/kadewe', async (req, res) => {
    try {
        const review = cleanKadeweReview(req.body && req.body.review);
        if (!Object.keys(review).length) return res.status(400).json({ error: 'Empty review' });
        const test = !!(req.body && req.body.test);
        await ensureKadeweTab();
        const row = [new Date().toISOString(), test ? 'TEST' : '', 'Charlotte Rhode',
            ...KADEWE_FIELDS.map(([k]) => (review[k] === undefined ? '' : review[k])),
            JSON.stringify(review)];
        await sheets.spreadsheets.values.append({
            spreadsheetId: SHEET_ID,
            range: `${KADEWE_TAB}!A:A`,
            valueInputOption: 'RAW',
            insertDataOption: 'INSERT_ROWS',
            resource: { values: [row] }
        });
        console.log('✅ KaDeWe review saved', test ? '(test)' : '');
        res.json({ success: true, fields: Object.keys(review).length });
    } catch (error) {
        console.error('❌ KaDeWe review failed:', error.message);
        res.status(500).json({ error: 'Failed to save review' });
    }
});

app.get('/api/kadewe/reviews', async (req, res) => {
    if (!kadeweTokenOk(req.get('x-kadewe-token'))) return res.status(403).json({ error: 'Forbidden' });
    try {
        await ensureKadeweTab();
        const r = await sheets.spreadsheets.values.get({ spreadsheetId: SHEET_ID, range: `${KADEWE_TAB}!A2:ZZ` });
        const jsonCol = 3 + KADEWE_FIELDS.length;
        const reviews = (r.data.values || []).map(row => {
            let review = {};
            try { review = JSON.parse(row[jsonCol] || '{}'); } catch (e) { review = {}; }
            return { time: row[0] || '', test: row[1] === 'TEST', review };
        }).reverse();
        res.set('Cache-Control', 'no-store');
        res.json({ reviews });
    } catch (error) {
        console.error('❌ KaDeWe read failed:', error.message);
        res.status(500).json({ error: 'Failed to read reviews' });
    }
});

// Serve frontend
app.get('*', (req, res) => {
    res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

// Initialize and start server
(async () => {
    try {
        await initializeGoogleSheets();

        // Initialize the new tab without delaying the existing site's startup.
        ensureNyeTab().catch(error => console.error('NYE tab initialization:', error.message));
        app.listen(PORT, () => {
            console.log(`🚀 Server running on port ${PORT}`);
            console.log(`📊 Using Google Sheets for storage`);
        });
    } catch (error) {
        console.error('❌ Failed to start server:', error.message);
        process.exit(1);
    }
})();
