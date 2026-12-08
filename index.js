// CRYPTO FIX
global.crypto = require('node:crypto').webcrypto;

// Crash වෙන්නේ නැතුව තියාගන්න
process.on('uncaughtException', (e) => console.log('Ignored Error:', e.message));
process.on('unhandledRejection', (e) => console.log('Ignored Rejection:', e?.message || e));

const { default: makeWASocket, useMultiFileAuthState, fetchLatestBaileysVersion, DisconnectReason, downloadContentFromMessage } = require('@whiskeysockets/baileys');
const pino = require('pino');
const fs = require('fs');
const path = require('path');

// ===== SIRIMATH CONFIG =====
const OWNER_NUMBER = '94778936490';
const OWNER_NAME = 'Sirimath';
const BOT_NAME = 'Sirimath';
let MODE = process.env.MODE || 'public';
let antiDelete = true;
let antiEdit = true;
const SESSION_ID = process.env.SESSION_ID || '';

let msgStore = {};
let isStarting = false;

async function initAuth() {
    const authDir = path.join(__dirname, 'auth');
    if (!fs.existsSync(authDir)) fs.mkdirSync(authDir, { recursive: true });
    const credsPath = path.join(authDir, 'creds.json');
    if (SESSION_ID && !fs.existsSync(credsPath)) {
        try {
            let b64 = SESSION_ID.includes('~') ? SESSION_ID.split('~')[1] : SESSION_ID;
            const decoded = Buffer.from(b64, 'base64').toString('utf-8');
            if (decoded.startsWith('{')) fs.writeFileSync(credsPath, decoded);
            console.log('✅ Silva SESSION_ID loaded!');
        } catch(e) { console.log('Session error:', e.message); }
    }
    return useMultiFileAuthState(authDir);
}

async function getMedia(msg) {
    const type = Object.keys(msg)[0];
    const stream = await downloadContentFromMessage(msg[type], type.replace('Message',''));
    let buf = Buffer.from([]);
    for await (const c of stream) buf = Buffer.concat([buf, c]);
    return { buf, type };
}

async function startBot() {
    if (isStarting) return;
    isStarting = true;
    const { state, saveCreds } = await initAuth();
    const { version } = await fetchLatestBaileysVersion();
    const sock = makeWASocket({
        version, auth: state,
        logger: pino({level:'silent'}),
        browser: ['SIRIMATH', 'Chrome', '1.0'],
        markOnlineOnConnect: false,
        getMessage: async (key) => { return msgStore[key.id]?.msg; }
    });
    sock.ev.on('creds.update', saveCreds);

    // FIX: SESSION_ID තියෙනකොට Pair Code එක එන්නේ නෑ!
    if (!sock.authState.creds.registered && !SESSION_ID) {
        setTimeout(async () => {
            try {
                const code = await sock.requestPairingCode(OWNER_NUMBER);
                console.log('🔑 PAIR CODE: ' + code);
            } catch(e) { console.log('Pair Code Error:', e.message); }
        }, 3000);
    }

    sock.ev.on('connection.update', (u) => {
        console.log('Connection:', u.connection, u.lastDisconnect?.error?.message || '');
        if (u.connection === 'open') {
            isStarting = false;
            console.log('✅ SIRIMATH Connected! Mode:', MODE);
        }
        if (u.connection === 'close') {
            isStarting = false;
            const r = u.lastDisconnect?.error?.output?.statusCode;
            console.log('Close reason code:', r);
            if (r !== DisconnectReason.loggedOut) {
                console.log('Reconnecting in 5 sec...');
                setTimeout(() => startBot(), 5000);
            } else {
                console.log('Logged out - අලුත් SESSION_ID එකක් ගන්න');
            }
        }
    });

    sock.ev.on('messages.upsert', async ({ messages, type }) => {
        if (type !== 'notify') return;
        for (const m of messages) {
            try {
            const from = m.key.remoteJid;
            const sender = m.key.participant || m.key.remoteJid;
            const senderNum = sender.replace(/[^0-9]/g, '');
            const isOwner = senderNum === OWNER_NUMBER;
            const isGroup = from.endsWith('@g.us');
            if (m.message && !m.key.fromMe) msgStore[m.key.id] = { msg: m.message, sender, from, time: Date.now() };
            let viewOnceMsg = m.message?.viewOnceMessage || m.message?.viewOnceMessageV2 || m.message?.viewOnceMessageV2Extension;
            if (viewOnceMsg) msgStore[m.key.id + '_vv'] = m;

            if (m.message?.reactionMessage) {
                const reactedId = m.message.reactionMessage.key?.id;
                const emoji = m.message.reactionMessage.text || '❤️';
                const vvMsg = msgStore[reactedId + '_vv'];
                if (vvMsg) {
                    try {
                        const inner = vvMsg.message.viewOnceMessage?.message || vvMsg.message.viewOnceMessageV2?.message || vvMsg.message.viewOnceMessageV2Extension?.message;
                        const { buf, type: mtype } = await getMedia(inner);
                        const ownerJid = OWNER_NUMBER + '@s.whatsapp.net';
                        const caption = `👁️ *AUTO SAVED - REACT!*\n\n${emoji} react kala: @${senderNum}\nChat: ${isGroup ? 'Group' : 'DM'}\n\n> SIRIMATH AUTO-VV`;
                        if (mtype.includes('image')) await sock.sendMessage(ownerJid, { image: buf, caption, mentions: [sender] });
                        else await sock.sendMessage(ownerJid, { video: buf, caption, mentions: [sender] });
                    } catch(e) { console.log('Auto VV error:', e.message); }
                }
                continue;
            }

            if (m.message?.protocolMessage?.type === 0 && antiDelete) {
                const deletedId = m.message.protocolMessage.key?.id;
                const old = msgStore[deletedId];
                if (old) {
                    const oldText = old.msg.conversation || old.msg.extendedTextMessage?.text || old.msg.imageMessage?.caption || old.msg.videoMessage?.caption || '[Media]';
                    await sock.sendMessage(old.from, { text: `🚨 *ANTI-DELETE*\n\n@${senderNum} delete karapu msg eka:\n\n${oldText}`, mentions: [sender] });
                }
                continue;
            }
            if (m.message?.protocolMessage?.type === 14 && antiEdit) {
                const edited = m.message.protocolMessage.editedMessage;
                const origId = m.message.protocolMessage.key?.id;
                const old = msgStore[origId];
                if (old) {
                    const oldText = old.msg.conversation || old.msg.extendedTextMessage?.text || '';
                    const newText = edited?.conversation || edited?.extendedTextMessage?.text || '';
                    await sock.sendMessage(from, { text: `✏️ *ANTI-EDIT*\n\n@${senderNum} edit kala:\n\n*Kalin:* ${oldText}\n*Dan:* ${newText}`, mentions: [sender] });
                }
                continue;
            }

            if (!m.message) continue;
            const text = m.message.conversation || m.message.extendedTextMessage?.text || m.message.imageMessage?.caption || m.message.videoMessage?.caption || '';
            if (!text.startsWith('.')) continue;
            const args = text.slice(1).trim().split(' ');
            const cmd = args[0].toLowerCase();
            if (MODE === 'private' && !isOwner) return;
            const reply = (t) => sock.sendMessage(from, { text: t }, { quoted: m });

            if (cmd === 'menu') await reply(`╭─── *SIRIMATH BOT* ───╮\n│ Owner: ${OWNER_NAME}\n│ Mode: ${MODE}\n╰─────────────────╯\n\n*.menu* - all commands\n*.alive* - bot alive da\n*.owner* - owner number\n*.vv* - one view photo open\n*.sv* - photo/video save\n*.antidelete* - on/off\n*.antiedit* - on/off\n*.mode* - private/public\n*.apply* - bot image change\n\n*NEW:* One-view ekata ❤️ react karama auto owner ta save wenawa!\n\n> ᴘᴏᴡᴇʀᴇᴅ ʙʏ ${BOT_NAME}`);
            if (cmd === 'alive') await reply(`✅ *${BOT_NAME} ALIVE!*\n\n👑 Owner: ${OWNER_NAME}\n📱 Number: ${OWNER_NUMBER}\n⚡ Mode: ${MODE}\n🛡️ AntiDelete: ${antiDelete?'ON':'OFF'}\n✏️ AntiEdit: ${antiEdit?'ON':'OFF'}\n\n> Sirimath Bot is Running!`);
            if (cmd === 'owner') await reply(`👑 *OWNER*\n\nName: ${OWNER_NAME}\nNumber: wa.me/${OWNER_NUMBER}`);
            if (cmd === 'mode') {
                if (!isOwner) return reply('Owner ta witharai!');
                if (args[1] === 'private' || args[1] === 'public') { MODE = args[1]; await reply(`✅ Mode wenas una: *${MODE}*`); }
                else await reply(`Mode eka: *${MODE}*`);
            }
            if (cmd === 'antidelete') {
                if (!isOwner) return reply('Owner ta witharai!');
                antiDelete = args[1] === 'off' ? false : true;
                await reply(`🛡️ AntiDelete: ${antiDelete?'ON':'OFF'}`);
            }
            if (cmd === 'antiedit') {
                if (!isOwner) return reply('Owner ta witharai!');
                antiEdit = args[1] === 'off' ? false : true;
                await reply(`✏️ AntiEdit: ${antiEdit?'ON':'OFF'}`);
            }
            if (cmd === 'vv') {
                const q = m.message.extendedTextMessage?.contextInfo?.quotedMessage;
                const vv = q?.viewOnceMessage || q?.viewOnceMessageV2 || q?.viewOnceMessageV2Extension;
                if (!vv) return reply('One-view photo ekakata reply karala *.vv* gahapan!');
                const inner = vv.message;
                const { buf, type: mtype } = await getMedia(inner);
                if (mtype.includes('image')) await sock.sendMessage(from, { image: buf, caption: '👁️ *One View Opened - SIRIMATH*' }, { quoted: m });
                else await sock.sendMessage(from, { video: buf, caption: '👁️ *One View Opened*' }, { quoted: m });
            }
            if (cmd === 'sv') {
                const q = m.message.extendedTextMessage?.contextInfo?.quotedMessage;
                if (!q) return reply('Photo/Video ekakata reply karala *.sv* gahapan!');
                const innerType = Object.keys(q)[0];
                const { buf } = await getMedia(q);
                if (innerType.includes('image')) await sock.sendMessage(from, { image: buf, caption: '📸 Saved by SIRIMATH' });
                else if (innerType.includes('video')) await sock.sendMessage(from, { video: buf, caption: '🎥 Saved by SIRIMATH' });
                else await reply('Photo/Video ekak nemei!');
            }
            if (cmd === 'apply') {
                if (!isOwner) return reply('Owner ta witharai!');
                const q = m.message.extendedTextMessage?.contextInfo?.quotedMessage;
                const imgMsg = q?.imageMessage || m.message.imageMessage;
                if (!imgMsg) return reply('Photo ekakata reply karala *.apply* gahapan!');
                const { buf } = await getMedia({ imageMessage: imgMsg });
                await sock.updateProfilePicture(sock.user.id, buf);
                await reply('✅ Bot image eka wenas una! 📸');
            }
            } catch(e) { console.log('Msg Error:', e.message); }
        }
    });
}
startBot();// CRYPTO FIX
global.crypto = require('node:crypto').webcrypto;

// Crash වෙන්නේ නැතුව තියාගන්න
process.on('uncaughtException', (e) => console.log('Ignored Error:', e.message));
process.on('unhandledRejection', (e) => console.log('Ignored Rejection:', e?.message || e));

const { default: makeWASocket, useMultiFileAuthState, fetchLatestBaileysVersion, DisconnectReason, downloadContentFromMessage } = require('@whiskeysockets/baileys');
const pino = require('pino');
const fs = require('fs');
const path = require('path');

// ===== SIRIMATH CONFIG =====
const OWNER_NUMBER = '94778936490';
const OWNER_NAME = 'Sirimath';
const BOT_NAME = 'Sirimath';
let MODE = process.env.MODE || 'public';
let antiDelete = true;
let antiEdit = true;
const SESSION_ID = process.env.SESSION_ID || '';

let msgStore = {};
let isStarting = false;

async function initAuth() {
    const authDir = path.join(__dirname, 'auth');
    if (!fs.existsSync(authDir)) fs.mkdirSync(authDir, { recursive: true });
    const credsPath = path.join(authDir, 'creds.json');
    if (SESSION_ID && !fs.existsSync(credsPath)) {
        try {
            let b64 = SESSION_ID.includes('~') ? SESSION_ID.split('~')[1] : SESSION_ID;
            const decoded = Buffer.from(b64, 'base64').toString('utf-8');
            if (decoded.startsWith('{')) fs.writeFileSync(credsPath, decoded);
            console.log('✅ Silva SESSION_ID loaded!');
        } catch(e) { console.log('Session error:', e.message); }
    }
    return useMultiFileAuthState(authDir);
}

async function getMedia(msg) {
    const type = Object.keys(msg)[0];
    const stream = await downloadContentFromMessage(msg[type], type.replace('Message',''));
    let buf = Buffer.from([]);
    for await (const c of stream) buf = Buffer.concat([buf, c]);
    return { buf, type };
}

async function startBot() {
    if (isStarting) return;
    isStarting = true;
    const { state, saveCreds } = await initAuth();
    const { version } = await fetchLatestBaileysVersion();
    const sock = makeWASocket({
        version, auth: state,
        logger: pino({level:'silent'}),
        browser: ['SIRIMATH', 'Chrome', '1.0'],
        markOnlineOnConnect: false,
        getMessage: async (key) => { return msgStore[key.id]?.msg; }
    });
    sock.ev.on('creds.update', saveCreds);

    // FIX: SESSION_ID තියෙනකොට Pair Code එක එන්නේ නෑ!
    if (!sock.authState.creds.registered && !SESSION_ID) {
        setTimeout(async () => {
            try {
                const code = await sock.requestPairingCode(OWNER_NUMBER);
                console.log('🔑 PAIR CODE: ' + code);
            } catch(e) { console.log('Pair Code Error:', e.message); }
        }, 3000);
    }

    sock.ev.on('connection.update', (u) => {
        console.log('Connection:', u.connection, u.lastDisconnect?.error?.message || '');
        if (u.connection === 'open') {
            isStarting = false;
            console.log('✅ SIRIMATH Connected! Mode:', MODE);
        }
        if (u.connection === 'close') {
            isStarting = false;
            const r = u.lastDisconnect?.error?.output?.statusCode;
            console.log('Close reason code:', r);
            if (r !== DisconnectReason.loggedOut) {
                console.log('Reconnecting in 5 sec...');
                setTimeout(() => startBot(), 5000);
            } else {
                console.log('Logged out - අලුත් SESSION_ID එකක් ගන්න');
            }
        }
    });

    sock.ev.on('messages.upsert', async ({ messages, type }) => {
        if (type !== 'notify') return;
        for (const m of messages) {
            try {
            const from = m.key.remoteJid;
            const sender = m.key.participant || m.key.remoteJid;
            const senderNum = sender.replace(/[^0-9]/g, '');
            const isOwner = senderNum === OWNER_NUMBER;
            const isGroup = from.endsWith('@g.us');
            if (m.message && !m.key.fromMe) msgStore[m.key.id] = { msg: m.message, sender, from, time: Date.now() };
            let viewOnceMsg = m.message?.viewOnceMessage || m.message?.viewOnceMessageV2 || m.message?.viewOnceMessageV2Extension;
            if (viewOnceMsg) msgStore[m.key.id + '_vv'] = m;

            if (m.message?.reactionMessage) {
                const reactedId = m.message.reactionMessage.key?.id;
                const emoji = m.message.reactionMessage.text || '❤️';
                const vvMsg = msgStore[reactedId + '_vv'];
                if (vvMsg) {
                    try {
                        const inner = vvMsg.message.viewOnceMessage?.message || vvMsg.message.viewOnceMessageV2?.message || vvMsg.message.viewOnceMessageV2Extension?.message;
                        const { buf, type: mtype } = await getMedia(inner);
                        const ownerJid = OWNER_NUMBER + '@s.whatsapp.net';
                        const caption = `👁️ *AUTO SAVED - REACT!*\n\n${emoji} react kala: @${senderNum}\nChat: ${isGroup ? 'Group' : 'DM'}\n\n> SIRIMATH AUTO-VV`;
                        if (mtype.includes('image')) await sock.sendMessage(ownerJid, { image: buf, caption, mentions: [sender] });
                        else await sock.sendMessage(ownerJid, { video: buf, caption, mentions: [sender] });
                    } catch(e) { console.log('Auto VV error:', e.message); }
                }
                continue;
            }

            if (m.message?.protocolMessage?.type === 0 && antiDelete) {
                const deletedId = m.message.protocolMessage.key?.id;
                const old = msgStore[deletedId];
                if (old) {
                    const oldText = old.msg.conversation || old.msg.extendedTextMessage?.text || old.msg.imageMessage?.caption || old.msg.videoMessage?.caption || '[Media]';
                    await sock.sendMessage(old.from, { text: `🚨 *ANTI-DELETE*\n\n@${senderNum} delete karapu msg eka:\n\n${oldText}`, mentions: [sender] });
                }
                continue;
            }
            if (m.message?.protocolMessage?.type === 14 && antiEdit) {
                const edited = m.message.protocolMessage.editedMessage;
                const origId = m.message.protocolMessage.key?.id;
                const old = msgStore[origId];
                if (old) {
                    const oldText = old.msg.conversation || old.msg.extendedTextMessage?.text || '';
                    const newText = edited?.conversation || edited?.extendedTextMessage?.text || '';
                    await sock.sendMessage(from, { text: `✏️ *ANTI-EDIT*\n\n@${senderNum} edit kala:\n\n*Kalin:* ${oldText}\n*Dan:* ${newText}`, mentions: [sender] });
                }
                continue;
            }

            if (!m.message) continue;
            const text = m.message.conversation || m.message.extendedTextMessage?.text || m.message.imageMessage?.caption || m.message.videoMessage?.caption || '';
            if (!text.startsWith('.')) continue;
            const args = text.slice(1).trim().split(' ');
            const cmd = args[0].toLowerCase();
            if (MODE === 'private' && !isOwner) return;
            const reply = (t) => sock.sendMessage(from, { text: t }, { quoted: m });

            if (cmd === 'menu') await reply(`╭─── *SIRIMATH BOT* ───╮\n│ Owner: ${OWNER_NAME}\n│ Mode: ${MODE}\n╰─────────────────╯\n\n*.menu* - all commands\n*.alive* - bot alive da\n*.owner* - owner number\n*.vv* - one view photo open\n*.sv* - photo/video save\n*.antidelete* - on/off\n*.antiedit* - on/off\n*.mode* - private/public\n*.apply* - bot image change\n\n*NEW:* One-view ekata ❤️ react karama auto owner ta save wenawa!\n\n> ᴘᴏᴡᴇʀᴇᴅ ʙʏ ${BOT_NAME}`);
            if (cmd === 'alive') await reply(`✅ *${BOT_NAME} ALIVE!*\n\n👑 Owner: ${OWNER_NAME}\n📱 Number: ${OWNER_NUMBER}\n⚡ Mode: ${MODE}\n🛡️ AntiDelete: ${antiDelete?'ON':'OFF'}\n✏️ AntiEdit: ${antiEdit?'ON':'OFF'}\n\n> Sirimath Bot is Running!`);
            if (cmd === 'owner') await reply(`👑 *OWNER*\n\nName: ${OWNER_NAME}\nNumber: wa.me/${OWNER_NUMBER}`);
            if (cmd === 'mode') {
                if (!isOwner) return reply('Owner ta witharai!');
                if (args[1] === 'private' || args[1] === 'public') { MODE = args[1]; await reply(`✅ Mode wenas una: *${MODE}*`); }
                else await reply(`Mode eka: *${MODE}*`);
            }
            if (cmd === 'antidelete') {
                if (!isOwner) return reply('Owner ta witharai!');
                antiDelete = args[1] === 'off' ? false : true;
                await reply(`🛡️ AntiDelete: ${antiDelete?'ON':'OFF'}`);
            }
            if (cmd === 'antiedit') {
                if (!isOwner) return reply('Owner ta witharai!');
                antiEdit = args[1] === 'off' ? false : true;
                await reply(`✏️ AntiEdit: ${antiEdit?'ON':'OFF'}`);
            }
            if (cmd === 'vv') {
                const q = m.message.extendedTextMessage?.contextInfo?.quotedMessage;
                const vv = q?.viewOnceMessage || q?.viewOnceMessageV2 || q?.viewOnceMessageV2Extension;
                if (!vv) return reply('One-view photo ekakata reply karala *.vv* gahapan!');
                const inner = vv.message;
                const { buf, type: mtype } = await getMedia(inner);
                if (mtype.includes('image')) await sock.sendMessage(from, { image: buf, caption: '👁️ *One View Opened - SIRIMATH*' }, { quoted: m });
                else await sock.sendMessage(from, { video: buf, caption: '👁️ *One View Opened*' }, { quoted: m });
            }
            if (cmd === 'sv') {
                const q = m.message.extendedTextMessage?.contextInfo?.quotedMessage;
                if (!q) return reply('Photo/Video ekakata reply karala *.sv* gahapan!');
                const innerType = Object.keys(q)[0];
                const { buf } = await getMedia(q);
                if (innerType.includes('image')) await sock.sendMessage(from, { image: buf, caption: '📸 Saved by SIRIMATH' });
                else if (innerType.includes('video')) await sock.sendMessage(from, { video: buf, caption: '🎥 Saved by SIRIMATH' });
                else await reply('Photo/Video ekak nemei!');
            }
            if (cmd === 'apply') {
                if (!isOwner) return reply('Owner ta witharai!');
                const q = m.message.extendedTextMessage?.contextInfo?.quotedMessage;
                const imgMsg = q?.imageMessage || m.message.imageMessage;
                if (!imgMsg) return reply('Photo ekakata reply karala *.apply* gahapan!');
                const { buf } = await getMedia({ imageMessage: imgMsg });
                await sock.updateProfilePicture(sock.user.id, buf);
                await reply('✅ Bot image eka wenas una! 📸');
            }
            } catch(e) { console.log('Msg Error:', e.message); }
        }
    });
}
startBot();
