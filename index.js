
global.crypto = require('node:crypto').webcrypto;

const {
    default: makeWASocket,
    useMultiFileAuthState,
    fetchLatestBaileysVersion,
    DisconnectReason,
    downloadContentFromMessage
} = require('@whiskeysockets/baileys');

const pino = require('pino');
const fs = require('fs');
const path = require('path');
const zlib = require('node:zlib');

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
let reconnectTimer = null;
let retryCount = 0;

// ===== SILVA SESSION =====
async function initAuth() {
    const authDir = path.join(__dirname, 'auth');

    fs.mkdirSync(authDir, { recursive: true });

    const credsPath = path.join(authDir, 'creds.json');

    if (SESSION_ID && !fs.existsSync(credsPath)) {
        try {
            const encoded = SESSION_ID.trim().includes('~')
                ? SESSION_ID.trim().slice(SESSION_ID.trim().indexOf('~') + 1)
                : SESSION_ID.trim();

            const packed = Buffer.from(encoded, 'base64');

            let decoded = null;

            const decoders = [
                () => zlib.gunzipSync(packed),
                () => zlib.inflateSync(packed),
                () => zlib.inflateRawSync(packed),
                () => packed
            ];

            for (const decode of decoders) {
                try {
                    const candidate = decode().toString('utf8').trim();
                    const parsed = JSON.parse(candidate);

                    if (
                        parsed &&
                        typeof parsed === 'object' &&
                        !Array.isArray(parsed)
                    ) {
                        decoded = JSON.stringify(parsed);
                        break;
                    }
                } catch (_) {}
            }

            if (!decoded) {
                throw new Error('Invalid SESSION_ID payload');
            }

            fs.writeFileSync(
                credsPath,
                decoded,
                { encoding: 'utf8', mode: 0o600 }
            );

            console.log('✅ Silva SESSION_ID decoded and restored');

        } catch (e) {
            console.error('❌ Session error:', e.message);
            throw e;
        }
    }

    if (!fs.existsSync(credsPath)) {
        throw new Error('No WhatsApp credentials found');
    }

    return await useMultiFileAuthState(authDir);
}

// ===== MEDIA DOWNLOAD =====
async function getMedia(msg) {
    const type = Object.keys(msg)[0];

    const stream = await downloadContentFromMessage(
        msg[type],
        type.replace('Message', '')
    );

    let buf = Buffer.from([]);

    for await (const c of stream) {
        buf = Buffer.concat([buf, c]);
    }

    return { buf, type };
}

// ===== START BOT =====
async function startBot() {
    if (isStarting) return;

    isStarting = true;

    try {
        const { state, saveCreds } = await initAuth();

        const { version } = await fetchLatestBaileysVersion();

        const sock = makeWASocket({
            version,
            auth: state,
            logger: pino({ level: 'silent' }),
            browser: ['SIRIMATH', 'Chrome', '1.0'],
            markOnlineOnConnect: false
        });

        sock.ev.on('creds.update', saveCreds);

        // ===== CONNECTION =====
        sock.ev.on('connection.update', (u) => {
            console.log(
                'Connection:',
                u.connection,
                u.lastDisconnect?.error?.message || ''
            );

            if (u.connection === 'open') {
                isStarting = false;
                retryCount = 0;

                if (reconnectTimer) {
                    clearTimeout(reconnectTimer);
                    reconnectTimer = null;
                }

                console.log('✅ SIRIMATH Connected! Mode:', MODE);
            }

            if (u.connection === 'close') {
                isStarting = false;

                const r = u.lastDisconnect?.error?.output?.statusCode;

                console.log('Close reason code:', r);

                if (r !== DisconnectReason.loggedOut && !reconnectTimer) {
                    retryCount++;

                    const delay = Math.min(5000 * retryCount, 30000);

                    console.log(
                        `Reconnecting in ${delay / 1000} sec...`
                    );

                    reconnectTimer = setTimeout(() => {
                        reconnectTimer = null;

                        startBot().catch(e =>
                            console.error('Reconnect error:', e.message)
                        );
                    }, delay);
                } else if (r === DisconnectReason.loggedOut) {
                    console.log('Logged out - අලුත් SESSION_ID එකක් ගන්න');
                }
            }
        });

        // ===== MESSAGES =====
        sock.ev.on('messages.upsert', async ({ messages, type }) => {

            // Self-chat outgoing messages can arrive as append
            if (type !== 'notify' && type !== 'append') return;

            for (const m of messages) {
                try {
                    if (!m.message) continue;

                    const from = m.key.remoteJid;

                    if (!from || from === 'status@broadcast') continue;

                    const botJid = sock.user.id
                        .split(':')[0]
                        .split('@')[0];

                    const chatJid = from
                        .split(':')[0]
                        .split('@')[0];

                    // ===== SELF CHAT DETECTION =====
                    const isSelfChat = chatJid === botJid;

                    // Ignore bot's outgoing messages in other chats
                    if (m.key.fromMe && !isSelfChat) continue;

                    const sender = isSelfChat
                        ? sock.user.id
                        : (m.key.participant || from);

                    const senderNum = sender
                        .split(':')[0]
                        .split('@')[0]
                        .replace(/[^0-9]/g, '');

                    const isOwner =
                        isSelfChat || senderNum === OWNER_NUMBER;

                    const isGroup = from.endsWith('@g.us');

                    // ===== MESSAGE STORE =====
                    if (m.message && !m.key.fromMe) {
                        msgStore[m.key.id] = {
                            msg: m.message,
                            sender,
                            from,
                            time: Date.now()
                        };
                    }

                    // ===== VIEW ONCE STORE =====
                    const viewOnceMsg =
                        m.message.viewOnceMessage ||
                        m.message.viewOnceMessageV2 ||
                        m.message.viewOnceMessageV2Extension;

                    if (viewOnceMsg) {
                        msgStore[m.key.id + '_vv'] = m;
                    }

                    // ===== AUTO VV REACT =====
                    if (m.message.reactionMessage) {
                        const reactedId =
                            m.message.reactionMessage.key?.id;

                        const emoji =
                            m.message.reactionMessage.text || '❤️';

                        const vvMsg = msgStore[reactedId + '_vv'];

                        if (vvMsg) {
                            try {
                                const inner =
                                    vvMsg.message.viewOnceMessage?.message ||
                                    vvMsg.message.viewOnceMessageV2?.message ||
                                    vvMsg.message.viewOnceMessageV2Extension?.message;

                                const { buf, type: mtype } =
                                    await getMedia(inner);

                                const ownerJid =
                                    OWNER_NUMBER + '@s.whatsapp.net';

                                const caption =
                                    `👁️ *AUTO SAVED - REACT!*\n\n` +
                                    `${emoji} react kala: @${senderNum}\n` +
                                    `Chat: ${isGroup ? 'Group' : 'DM'}\n\n` +
                                    `> SIRIMATH AUTO-VV`;

                                if (mtype.includes('image')) {
                                    await sock.sendMessage(ownerJid, {
                                        image: buf,
                                        caption,
                                        mentions: [sender]
                                    });
                                } else {
                                    await sock.sendMessage(ownerJid, {
                                        video: buf,
                                        caption,
                                        mentions: [sender]
                                    });
                                }

                                console.log('✅ Auto VV saved:', emoji);

                            } catch (e) {
                                console.log('Auto VV error:', e.message);
                            }
                        }

                        continue;
                    }

                    // ===== ANTIDELETE =====
                    if (
                        m.message.protocolMessage?.type === 0 &&
                        antiDelete
                    ) {
                        const deletedId =
                            m.message.protocolMessage.key?.id;

                        const old = msgStore[deletedId];

                        if (old) {
                            const oldText =
                                old.msg.conversation ||
                                old.msg.extendedTextMessage?.text ||
                                old.msg.imageMessage?.caption ||
                                old.msg.videoMessage?.caption ||
                                '[Media]';

                            await sock.sendMessage(old.from, {
                                text:
                                    `🚨 *ANTI-DELETE*\n\n` +
                                    `@${senderNum} delete karapu msg eka:\n\n` +
                                    oldText,
                                mentions: [sender]
                            });
                        }

                        continue;
                    }

                    // ===== ANTIEDIT =====
                    if (
                        m.message.protocolMessage?.type === 14 &&
                        antiEdit
                    ) {
                        const edited =
                            m.message.protocolMessage.editedMessage;

                        const origId =
                            m.message.protocolMessage.key?.id;

                        const old = msgStore[origId];

                        if (old) {
                            const oldText =
                                old.msg.conversation ||
                                old.msg.extendedTextMessage?.text || '';

                            const newText =
                                edited?.conversation ||
                                edited?.extendedTextMessage?.text || '';

                            await sock.sendMessage(from, {
                                text:
                                    `✏️ *ANTI-EDIT*\n\n` +
                                    `@${senderNum} edit kala:\n\n` +
                                    `*Kalin:* ${oldText}\n` +
                                    `*Dan:* ${newText}`,
                                mentions: [sender]
                            });
                        }

                        continue;
                    }

                    // ===== COMMAND HANDLER =====
                    const text =
                        m.message.conversation ||
                        m.message.extendedTextMessage?.text ||
                        m.message.imageMessage?.caption ||
                        m.message.videoMessage?.caption || '';

                    if (!text.startsWith('.')) continue;

                    const args = text.slice(1).trim().split(/\s+/);
                    const cmd = args[0].toLowerCase();

                    if (MODE === 'private' && !isOwner) continue;

                    const reply = (t) =>
                        sock.sendMessage(
                            from,
                            { text: t },
                            { quoted: m }
                        );

                    // ===== MENU =====
                    if (cmd === 'menu') {
                        await reply(
`╭─── *SIRIMATH BOT* ───╮
│ Owner: ${OWNER_NAME}
│ Mode: ${MODE}
╰─────────────────╯

*.menu* - all commands
*.alive* - bot alive da
*.owner* - owner number
*.vv* - one view photo open (reply karala)
*.sv* - photo/video save (reply karala)
*.antidelete* - on/off
*.antiedit* - on/off
*.mode* - private/public
*.apply* - bot image change (photo reply karala)

*NEW:* One-view ekata ❤️ react karama auto owner ta save wenawa!

> ᴘᴏᴡᴇʀᴇᴅ ʙʏ ${BOT_NAME}`
                        );
                    }

                    // ===== ALIVE =====
                    if (cmd === 'alive') {
                        await reply(
`✅ *${BOT_NAME} ALIVE!*

👑 Owner: ${OWNER_NAME}
📱 Number: ${OWNER_NUMBER}
⚡ Mode: ${MODE}
🛡️ AntiDelete: ${antiDelete ? 'ON' : 'OFF'}
✏️ AntiEdit: ${antiEdit ? 'ON' : 'OFF'}

> Sirimath Bot is Running!`
                        );
                    }

                    // ===== OWNER =====
                    if (cmd === 'owner') {
                        await reply(
`👑 *OWNER*

Name: ${OWNER_NAME}
Number: wa.me/${OWNER_NUMBER}`
                        );
                    }

                    // ===== MODE =====
                    if (cmd === 'mode') {
                        if (!isOwner) {
                            await reply('Owner ta witharai!');
                            continue;
                        }

                        if (
                            args[1] === 'private' ||
                            args[1] === 'public'
                        ) {
                            MODE = args[1];

                            await reply(
                                `✅ Mode wenas una: *${MODE}*`
                            );
                        } else {
                            await reply(
                                `Mode eka: *${MODE}*\n\n` +
                                `Wenas karanna: *.mode private* / *.mode public*`
                            );
                        }
                    }

                    // ===== ANTIDELETE =====
                    if (cmd === 'antidelete') {
                        if (!isOwner) {
                            await reply('Owner ta witharai!');
                            continue;
                        }

                        antiDelete = args[1] === 'off' ? false : true;

                        await reply(
                            `🛡️ AntiDelete: ${antiDelete ? 'ON' : 'OFF'}`
                        );
                    }

                    // ===== ANTIEDIT =====
                    if (cmd === 'antiedit') {
                        if (!isOwner) {
                            await reply('Owner ta witharai!');
                            continue;
                        }

                        antiEdit = args[1] === 'off' ? false : true;

                        await reply(
                            `✏️ AntiEdit: ${antiEdit ? 'ON' : 'OFF'}`
                        );
                    }

                    // ===== VV =====
                    if (cmd === 'vv') {
                        const q =
                            m.message.extendedTextMessage
                                ?.contextInfo?.quotedMessage;

                        const vv =
                            q?.viewOnceMessage ||
                            q?.viewOnceMessageV2 ||
                            q?.viewOnceMessageV2Extension;

                        if (!vv) {
                            await reply(
                                'One-view photo ekakata reply karala *.vv* gahapan!'
                            );
                            continue;
                        }

                        const inner = vv.message;

                        const { buf, type: mtype } =
                            await getMedia(inner);

                        if (mtype.includes('image')) {
                            await sock.sendMessage(from, {
                                image: buf,
                                caption: '👁️ *One View Opened - SIRIMATH*'
                            }, { quoted: m });
                        } else {
                            await sock.sendMessage(from, {
                                video: buf,
                                caption: '👁️ *One View Opened*'
                            }, { quoted: m });
                        }
                    }

                    // ===== SV =====
                    if (cmd === 'sv') {
                        const q =
                            m.message.extendedTextMessage
                                ?.contextInfo?.quotedMessage;

                        if (!q) {
                            await reply(
                                'Photo/Video ekakata reply karala *.sv* gahapan!'
                            );
                            continue;
                        }

                        const innerType = Object.keys(q)[0];

                        const { buf } = await getMedia(q);

                        if (innerType.includes('image')) {
                            await sock.sendMessage(from, {
                                image: buf,
                                caption: '📸 Saved by SIRIMATH'
                            });
                        } else if (innerType.includes('video')) {
                            await sock.sendMessage(from, {
                                video: buf,
                                caption: '🎥 Saved by SIRIMATH'
                            });
                        } else {
                            await reply('Photo/Video ekak nemei!');
                        }
                    }

                    // ===== APPLY =====
                    if (cmd === 'apply') {
                        if (!isOwner) {
                            await reply('Owner ta witharai!');
                            continue;
                        }

                        const q =
                            m.message.extendedTextMessage
                                ?.contextInfo?.quotedMessage;

                        const imgMsg =
                            q?.imageMessage || m.message.imageMessage;

                        if (!imgMsg) {
                            await reply(
                                'Photo ekakata reply karala *.apply* gahapan!'
                            );
                            continue;
                        }

                        const { buf } = await getMedia({
                            imageMessage: imgMsg
                        });

                        await sock.updateProfilePicture(
                            sock.user.id,
                            buf
                        );

                        await reply('✅ Bot image eka wenas una! 📸');
                    }

                } catch (e) {
                    console.error(
                        'Message handler error:',
                        e.stack || e.message
                    );
                }
            }
        });

    } catch (e) {
        isStarting = false;

        console.error('❌ Bot startup error:', e.stack || e.message);

        if (!reconnectTimer) {
            retryCount++;

            const delay = Math.min(5000 * retryCount, 30000);

            reconnectTimer = setTimeout(() => {
                reconnectTimer = null;

                startBot().catch(err =>
                    console.error('Startup retry error:', err.message)
                );
            }, delay);
        }
    }
}

// ===== RUN =====
startBot().catch(e =>
    console.error('Fatal startup error:', e.message)
);
