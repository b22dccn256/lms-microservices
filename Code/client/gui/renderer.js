// renderer.js

const soundSend = new Audio('../assets/sound/send.mp3');
const soundReceive = new Audio('../assets/sound/receive.mp3');
// Âm thanh notification tạm thay bằng soundReceive
const soundNotification = new Audio('../assets/sound/receive.mp3'); 

let myNodeId = '';
let currentActiveChat = null; // Tên phòng hoặc Peer ID
let isGroupChat = false; 

// Lưu trữ lịch sử tin nhắn
// Cấu trúc: { 'peer_1': [{ sender: 'peer_1', text: 'hello', isMine: false, seq: '...', status: 'sent' }] }
const chatData = {}; 

// Danh sách peers và phòng
const knownPeers = new Set();
const peerStatuses = new Map(); // peerId -> { status: 'online'|'offline', lastSeen }
const joinedRooms = new Map(); 
const mutedRooms = new Set(); // Muted room keys

// Để hàm truy cập được từ HTML onclick
window.switchChat = function(chatId, isGroup) {
    currentActiveChat = chatId;
    isGroupChat = isGroup;

    let displayName = chatId;
    if (isGroup && joinedRooms.has(chatId)) {
        displayName = joinedRooms.get(chatId);
    }

    document.querySelector('.chat-title-info h2').innerText = isGroup ? `Phòng: ${displayName}` : `Riêng: ${chatId}`;
    document.querySelector('.chat-title-info .peer-count').innerText = isGroup ? `Mã phòng (Key): ${chatId}` : 'Chat Trực tiếp';
    
    renderChatHistory(chatId);
    updateSidebar();
    updateRightPanel();
};

window.joinRoom = function(roomKey) {
    if (!roomKey) return;
    // Tự suy luận Tên phòng viết hoa từ slug roomKey nếu chưa có tên trong map
    let roomName = roomKey;
    if (roomKey.includes('#')) {
        const parts = roomKey.split('#')[0].split('-');
        roomName = parts.map(p => p.charAt(0).toUpperCase() + p.slice(1)).join(' ');
    }
    joinedRooms.set(roomKey, roomName);
    window.p2pAPI.joinRoom(roomKey);
    updateSidebar();
    switchChat(roomKey, true);
};

document.addEventListener('DOMContentLoaded', () => {
    const updateBootstrapStatus = (data) => {
        const statusEl = document.getElementById('bootstrap-status-text');
        if (!statusEl || !data) return;

        statusEl.classList.toggle('connected', !!data.connected);
        statusEl.classList.toggle('offline', !data.connected);
        statusEl.innerText = data.connected
            ? `Bootstrap: Connected ${data.host}:${data.port}`
            : `Bootstrap: Offline ${data.host}:${data.port}`;
    };

    const refreshKnownPeers = async () => {
        const users = await window.p2pAPI.getUsers();
        knownPeers.clear();
        peerStatuses.clear();
        users.forEach(u => {
            const peerId = u.id || u;
            if (peerId && peerId !== myNodeId) {
                knownPeers.add(peerId);
                peerStatuses.set(peerId, {
                    status: u.status || 'online',
                    lastSeen: u.lastSeen || null
                });
            }
        });
        updateSidebar();
        updateRightPanel();
    };

    // 1. Nhận thông tin node
    window.p2pAPI.onNodeReady(async (data) => {
        myNodeId = data.id;
        document.getElementById('network-status-text').innerText = `Trực tuyến - Định danh: ${myNodeId}`;
        updateBootstrapStatus(await window.p2pAPI.getBootstrapStatus());
        
        // Cập nhật tên của mình lên giao diện
        document.querySelector('.user-name').innerText = myNodeId;
        const avatarSrc = window.LetterAvatar ? window.LetterAvatar.generate(myNodeId, 40) : '';
        document.querySelector('.user-profile .avatar').src = avatarSrc;

        // Fetch danh sách user hiện tại (tránh lỗi lỡ mất event lúc giao diện đang load)
        await refreshKnownPeers();

        // Auto switch phòng mặc định
        window.switchChat('NETWORK_BROADCAST', true);

        // Báo hiệu UI đã sẵn sàng nhận các gói tin đệm từ main process
        if (window.p2pAPI.uiReady) {
            window.p2pAPI.uiReady();
        }
    });

    setInterval(() => {
        if (myNodeId) refreshKnownPeers();
    }, 3000);

    // 2. Gửi tin nhắn
    const chatInput = document.querySelector('.chat-input');
    const sendBtn = document.querySelector('.send-btn');

    // Xử lý gửi File (Tính năng Nâng cao)
    const attachBtn = document.querySelector('.attach-btn');
    const fileInput = document.getElementById('file-input');

    if (attachBtn && fileInput) {
        attachBtn.addEventListener('click', () => {
            fileInput.click();
        });

        fileInput.addEventListener('change', (e) => {
            const file = e.target.files[0];
            if (!file) return;
            
            // Giới hạn file 5MB cho bài tập
            if (file.size > 5 * 1024 * 1024) {
                alert("Vui lòng chọn file nhỏ hơn 5MB.");
                return;
            }

            const reader = new FileReader();
            reader.onload = async (ev) => {
                const base64Data = ev.target.result;
                const fileMsgObj = {
                    type: 'file',
                    name: file.name,
                    mime: file.type,
                    data: base64Data
                };
                
                const msgString = JSON.stringify(fileMsgObj);
                await performSendMessage(msgString);
            };
            reader.readAsDataURL(file);
            fileInput.value = ''; // Reset
        });
    }

    const performSendMessage = async (msgText) => {
        if (!currentActiveChat) return;
        const seq = Date.now().toString();

        if (!chatData[currentActiveChat]) chatData[currentActiveChat] = [];
        const isSecure = currentActiveChat !== 'NETWORK_BROADCAST';
        chatData[currentActiveChat].push({ 
            sender: myNodeId, 
            text: msgText, 
            isMine: true, 
            seq, 
            status: 'sending',
            isEncrypted: isSecure,
            ciphertext: isSecure ? 'Tin nhắn chứa file đính kèm (hoặc text) được mã hóa AES-256-GCM.' : ''
        });
        
        renderChatHistory(currentActiveChat);
        soundSend.currentTime = 0;
        soundSend.play().catch(e => console.log(e));

        if (currentActiveChat === 'NETWORK_BROADCAST') {
            const success = await window.p2pAPI.sendGlobal(msgText);
            updateMessageStatus(currentActiveChat, seq, success === false ? 'error' : 'sent');
        } else if (isGroupChat) {
            const success = await window.p2pAPI.sendRoom(currentActiveChat, msgText);
            // Room chat không có ACK, nhưng vẫn check lỗi bootstrap offline
            updateMessageStatus(currentActiveChat, seq, success === false ? 'error' : 'sent');
        } else {
            const success = await window.p2pAPI.sendDm(currentActiveChat, msgText, seq);
            if (success) {
                updateMessageStatus(currentActiveChat, seq, 'read');
            } else {
                updateMessageStatus(currentActiveChat, seq, 'error');
            }
        }
    };

    const sendMessage = async () => {
        if (!chatInput || !currentActiveChat) return;
        const msg = chatInput.value.trim();
        if (msg === '') return;
        chatInput.value = '';
        await performSendMessage(msg);
    };

    chatInput.addEventListener('keypress', (e) => {
        if (e.key === 'Enter') sendMessage();
    });
    sendBtn.addEventListener('click', sendMessage);

    // 3. Lắng nghe các event từ Backend
    window.p2pAPI.onPeerDiscovered((data) => {
        knownPeers.add(data.peerId);
        peerStatuses.set(data.peerId, { status: 'online', lastSeen: Date.now() });
        updateSidebar();
        updateRightPanel();
        
        // Thêm thông báo system vào Global Chat
        if (!chatData['NETWORK_BROADCAST']) chatData['NETWORK_BROADCAST'] = [];
        chatData['NETWORK_BROADCAST'].push({
            isSystem: true,
            text: `👋 Peer ${data.peerId} vừa tham gia mạng.`
        });
        if (currentActiveChat === 'NETWORK_BROADCAST') renderChatHistory('NETWORK_BROADCAST');
    });

    window.p2pAPI.onPeerDisconnected((peerId) => {
        if (peerId && peerId !== myNodeId) {
            knownPeers.add(peerId); // giữ peer trong danh bạ để vẫn click chat được
            const current = peerStatuses.get(peerId) || {};
            peerStatuses.set(peerId, {
                status: 'offline',
                lastSeen: current.lastSeen || Date.now()
            });
        }
        updateSidebar();
        updateRightPanel();
        
        if (!chatData['NETWORK_BROADCAST']) chatData['NETWORK_BROADCAST'] = [];
        chatData['NETWORK_BROADCAST'].push({
            isSystem: true,
            text: `🚪 Peer ${peerId} đã rời mạng.`
        });
        if (currentActiveChat === 'NETWORK_BROADCAST') renderChatHistory('NETWORK_BROADCAST');
    });

    window.p2pAPI.onMessage((msg) => {
        // msg: { type, from, text, payload }
        let chatId;
        
        if (msg.type === 'DIRECT_CHAT') {
            chatId = msg.from;
        } else if (msg.type === 'GROUP_CHAT') {
            chatId = msg.payload.roomId;
        } else if (msg.type === 'GLOBAL_CHAT') {
            chatId = 'NETWORK_BROADCAST';
        } else if (msg.type === 'ROOM_JOIN' || msg.type === 'ROOM_LEAVE') {
            // Cập nhật right panel khi có người vào/rời phòng
            updateRightPanel();
            
            chatId = msg.payload.roomId;
            if (!chatData[chatId]) chatData[chatId] = [];
            const action = msg.type === 'ROOM_JOIN' ? 'tham gia' : 'rời';
            const icon = msg.type === 'ROOM_JOIN' ? '👋' : '🚪';
            chatData[chatId].push({
                isSystem: true,
                text: `${icon} ${msg.from} vừa ${action} phòng.`
            });
            if (currentActiveChat === chatId) renderChatHistory(chatId);
            return;
        }

        if (chatId) {
            // Tự động thêm người lạ vào danh sách nếu họ nhắn tin cho mình
            if (!knownPeers.has(msg.from) && msg.from !== myNodeId) {
                knownPeers.add(msg.from);
            }
            if (msg.from && msg.from !== myNodeId) {
                peerStatuses.set(msg.from, { status: 'online', lastSeen: Date.now() });
            }

            if (!chatData[chatId]) chatData[chatId] = [];
            let forwardedFrom = msg.forwardedFrom || null;
            let messageTextRaw = msg.decryptedText || msg.payload?.text || msg.text || '';
            let messageText = messageTextRaw;

            // Nếu tin nhắn chưa được bóc tách ở backend (ví dụ: tin nhắn plaintext/global chat)
            if (!forwardedFrom) {
                try {
                    const parsed = JSON.parse(messageTextRaw);
                    if (parsed && typeof parsed === 'object' && parsed.text && parsed.forwardedFrom) {
                        messageText = parsed.text;
                        forwardedFrom = parsed.forwardedFrom;
                    }
                } catch (e) {
                    // Không phải JSON hợp lệ
                }
            }

            chatData[chatId].push({ 
                sender: msg.from, 
                text: messageText, 
                isMine: false,
                isEncrypted: msg.isEncrypted || false,
                ciphertext: msg.ciphertext || '',
                forwardedFrom: forwardedFrom
            });
            
            if (!mutedRooms.has(chatId)) {
                soundReceive.currentTime = 0;
                soundReceive.play().catch(e => console.log(e));
            }

            if (currentActiveChat === chatId) {
                renderChatHistory(chatId);
            } else {
                // TODO: Hiển thị badge chưa đọc ở Sidebar (Đơn giản hóa: tự update sidebar)
            }
            updateSidebar(); // Để đảm bảo phòng/peer xuất hiện
        }
    });

    window.p2pAPI.onMessageAck((data) => {
        // data: { seq, from, clientMsgId }
        // Hỗ trợ đổi trạng thái cho tin nhắn gửi lúc peer kia offline (ACK đến muộn)
        if (data && data.clientMsgId && chatData[data.from]) {
            updateMessageStatus(data.from, data.clientMsgId, 'read');
            return;
        }

        // Fallback: nếu không có clientMsgId thì đổi tin lỗi gần nhất về read
        if (data && data.from && chatData[data.from]) {
            const msgs = chatData[data.from];
            for (let i = msgs.length - 1; i >= 0; i--) {
                if (msgs[i].isMine && msgs[i].status === 'error') {
                    updateMessageStatus(data.from, msgs[i].seq, 'read');
                    break;
                }
            }
        }
    });

    window.p2pAPI.onBootstrapStatus(updateBootstrapStatus);

    window.p2pAPI.onSendError((data) => {
        // Cập nhật trạng thái tin nhắn thành error — không dùng alert() để tránh block UI
        // Tìm tất cả tin nhắn đang 'sending' trong chat tương ứng và đánh dấu lỗi
        const targetChatId = data.target === 'broadcast' ? 'NETWORK_BROADCAST' : data.target;
        if (targetChatId && chatData[targetChatId]) {
            if (data.clientMsgId) {
                updateMessageStatus(targetChatId, data.clientMsgId, 'error');
                return;
            }
            const msgs = chatData[targetChatId];
            let updated = false;
            for (let i = msgs.length - 1; i >= 0; i--) {
                if (msgs[i].isMine && msgs[i].status === 'sending') {
                    updateMessageStatus(targetChatId, msgs[i].seq, 'error');
                    updated = true;
                    break;
                }
            }
        }
    });

    // 4. Panel Đóng mở
    const closePanelBtn = document.querySelector('.close-panel');
    const rightPanel = document.querySelector('.right-panel');
    if (closePanelBtn && rightPanel) {
        closePanelBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            rightPanel.style.display = rightPanel.style.display === 'none' ? 'flex' : 'none';
        });
    }

    // Custom HTML Modal control logic
    const roomModal = document.getElementById('room-modal');
    const modalTitle = document.getElementById('modal-title');
    const modalInput = document.getElementById('modal-room-input');
    const confirmBtn = document.querySelector('.confirm-modal-btn');
    const cancelBtn = document.querySelector('.cancel-modal-btn');
    const closeModalBtn = document.querySelector('.close-modal-btn');
    
    let modalCallback = null;

    const showRoomModal = (title, placeholderText, callback) => {
        if (!roomModal || !modalTitle || !modalInput) return;
        modalTitle.textContent = title;
        modalInput.placeholder = placeholderText;
        modalInput.value = '';
        roomModal.style.display = 'flex';
        modalInput.focus();
        modalCallback = callback;
    };

    const hideRoomModal = () => {
        if (roomModal) roomModal.style.display = 'none';
        modalCallback = null;
    };

    if (confirmBtn && modalInput) {
        const submitModal = () => {
            const val = modalInput.value.trim();
            if (val && modalCallback) {
                modalCallback(val);
            }
            hideRoomModal();
        };
        confirmBtn.addEventListener('click', submitModal);
        modalInput.addEventListener('keypress', (e) => {
            if (e.key === 'Enter') submitModal();
        });
    }

    if (cancelBtn) cancelBtn.addEventListener('click', hideRoomModal);
    if (closeModalBtn) closeModalBtn.addEventListener('click', hideRoomModal);

    // 5. Nút New Room
    const newRoomBtn = document.querySelector('.btn-new-room');
    if (newRoomBtn) {
        newRoomBtn.addEventListener('click', () => {
            showRoomModal("Tạo phòng chat mới", "Nhập tên phòng...", async (roomName) => {
                const roomKey = await window.p2pAPI.createRoom(roomName);
                if (roomKey) {
                    joinedRooms.set(roomKey, roomName);
                    updateSidebar();
                    switchChat(roomKey, true);
                    alert(`🎉 Tạo phòng "${roomName}" thành công!\nMã phòng (Room Key): ${roomKey}\nHãy gửi mã này cho bạn bè.`);
                }
            });
        });
    }

    // 6. Nút Join Room (Fix #2)
    const joinRoomBtn = document.querySelector('.btn-join-room');
    if (joinRoomBtn) {
        joinRoomBtn.addEventListener('click', () => {
            showRoomModal("Tham gia phòng chat", "Nhập mã phòng (Key)...", (roomName) => {
                window.joinRoom(roomName);
            });
        });
    }

    // 7. Nút Disconnect — Graceful Shutdown (Fix #3)
    const disconnectBtn = document.querySelector('.btn-disconnect');
    if (disconnectBtn) {
        disconnectBtn.addEventListener('click', () => {
            const confirmed = confirm("Bạn có chắc muốn ngắt kết nối và đóng ứng dụng?");
            if (confirmed) {
                window.p2pAPI.disconnect();
            }
        });
    }

    // 8. Search filter cho sidebar (Fix #4)
    const searchInput = document.querySelector('.search-box input');
    if (searchInput) {
        searchInput.addEventListener('input', (e) => {
            const query = e.target.value.toLowerCase().trim();
            filterSidebar(query);
        });
    }

    // 9. Emoji picker (Fix #5)
    const emojiBtn = document.querySelector('.emoji-btn');
    const emojiPanel = document.getElementById('emoji-panel');
    if (emojiBtn && emojiPanel) {
        emojiBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            emojiPanel.style.display = emojiPanel.style.display === 'none' ? 'block' : 'none';
        });

        // Đóng emoji panel khi click ra ngoài
        document.addEventListener('click', (e) => {
            if (emojiPanel.style.display !== 'none' && !emojiPanel.contains(e.target) && !emojiBtn.contains(e.target)) {
                emojiPanel.style.display = 'none';
            }
        });

        // Load emoji vào panel
        loadEmojiPanel();
    }
});

// ==================== EMOJI ====================
async function loadEmojiPanel() {
    const emojiPanel = document.getElementById('emoji-panel');
    if (!emojiPanel) return;
    
    // Danh sách emoji phổ biến (không cần load file JSON lớn)
    const commonEmojis = [
        '😀', '😃', '😄', '😁', '😆', '😅', '🤣', '😂', '🙂', '😊',
        '😇', '🥰', '😍', '🤩', '😘', '😗', '😋', '😛', '😜', '🤪',
        '😎', '🤗', '🤔', '🤭', '🤫', '😏', '😒', '🙄', '😬', '😮',
        '😯', '😲', '😳', '🥺', '😢', '😭', '😤', '😡', '🤬', '😈',
        '👍', '👎', '👋', '🤝', '👏', '🙌', '🙏', '💪', '❤️', '🔥',
        '⭐', '🎉', '🎊', '💯', '✅', '❌', '⚡', '💡', '🚀', '👀'
    ];

    const chatInput = document.querySelector('.chat-input');
    
    emojiPanel.innerHTML = commonEmojis.map(emoji => 
        `<span class="emoji-item">${emoji}</span>`
    ).join('');

    emojiPanel.addEventListener('click', (e) => {
        if (e.target.classList.contains('emoji-item')) {
            if (chatInput) {
                chatInput.value += e.target.textContent;
                chatInput.focus();
            }
            emojiPanel.style.display = 'none';
        }
    });
}

// ==================== RENDER ====================
function renderChatHistory(chatId) {
    const history = document.querySelector('.chat-history');
    if (!history) return;
    history.innerHTML = '';

    const messages = chatData[chatId] || [];
    messages.forEach(msg => {
        if (msg.isSystem) {
            history.insertAdjacentHTML('beforeend', `
                <div class="message-group system" style="display: flex; justify-content: center; margin: 12px 0;">
                    <div style="background: rgba(0,0,0,0.06); padding: 4px 16px; border-radius: 12px; font-size: 12px; color: var(--text-muted); font-weight: 500;">
                        ${msg.text}
                    </div>
                </div>
            `);
            return;
        }

        const avatarSrc = window.LetterAvatar ? window.LetterAvatar.generate(msg.sender, 40) : '';
        let statusHtml = '';
        if (msg.isMine) {
            if (msg.status === 'sending') statusHtml = '<i class="fa-regular fa-clock text-muted"></i> Đang gửi...';
            else if (msg.status === 'sent') statusHtml = '<i class="fa-solid fa-check text-muted" style="color:gray;"></i>';
            else if (msg.status === 'read') statusHtml = '<i class="fa-solid fa-check-double" style="color:blue;"></i>';
            else if (msg.status === 'error') statusHtml = '<i class="fa-solid fa-circle-exclamation msg-error-icon" title="Tin nhắn chưa được gửi đến người nhận (mất kết nối)"></i> <span class="msg-error-text">Không gửi được</span>';
        }

        let secureBadge = '';
        if (msg.isEncrypted) {
            secureBadge = `
                <div class="e2ee-badge" style="font-size: 10px; color: var(--success); margin-top: 6px; display: flex; align-items: center; gap: 4px; border-top: 1px solid rgba(0,0,0,0.05); padding-top: 4px; cursor: pointer;" onclick="alert('🔑 CHI TIẾT MÃ HÓA ĐẦU-CUỐI (E2EE):\\n\\n- Thuật toán: AES-256-GCM\\n- Khóa thỏa thuận: ECDH secp256k1\\n- Ciphertext (Dữ liệu truyền trên mạng):\\n\\n${msg.ciphertext || 'Đã mã hoá bí mật'}')">
                    <i class="fa-solid fa-user-shield"></i> E2EE Secured (Xem Cipher)
                </div>
            `;
        }

        // Xử lý chuỗi an toàn khi truyền qua HTML attribute onclick
        const escapedText = (msg.text || '').replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/"/g, '&quot;').replace(/\n/g, '\\n');
        const escapedSender = (msg.forwardedFrom || msg.sender || '').replace(/\\/g, '\\\\').replace(/'/g, "\\'");

        const actionsHtml = `
            <div class="message-actions">
                <i class="fa-solid fa-share" title="Chuyển tiếp" onclick="window.initiateForward('${escapedText}', '${escapedSender}')" style="cursor: pointer; color: var(--text-muted);"></i>
            </div>
        `;

        let forwardedHeader = '';
        if (msg.forwardedFrom) {
            forwardedHeader = `
                <div style="font-size: 11px; color: var(--text-muted); font-style: italic; margin-bottom: 4px; display: flex; align-items: center; gap: 4px; border-bottom: 1px dashed rgba(0,0,0,0.1); padding-bottom: 4px;">
                    <i class="fa-solid fa-share" style="transform: scaleX(-1);"></i> Chuyển tiếp từ ${msg.forwardedFrom}
                </div>
            `;
        }

        // Kiểm tra nếu nội dung là File Transfer JSON
        let contentHtml = msg.text;
        try {
            if (msg.text.startsWith('{') && msg.text.includes('"type":"file"')) {
                const parsed = JSON.parse(msg.text);
                if (parsed && parsed.type === 'file' && parsed.data) {
                    if (parsed.mime && parsed.mime.startsWith('image/')) {
                        contentHtml = `<a href="${parsed.data}" download="${parsed.name}" title="Click để tải về"><img src="${parsed.data}" style="max-width: 250px; border-radius: 8px; margin-top: 4px; display: block;" alt="${parsed.name}"/></a>
                                       <div style="font-size: 11px; margin-top: 4px; opacity: 0.8;">📎 ${parsed.name}</div>`;
                    } else {
                        contentHtml = `<div style="display:flex; align-items:center; gap:8px; background:rgba(0,0,0,0.1); padding:8px 12px; border-radius:8px; margin-top:4px;">
                                           <i class="fa-solid fa-file" style="font-size: 24px;"></i>
                                           <div style="flex:1; overflow:hidden;">
                                               <div style="font-weight: 500; font-size: 13px; text-overflow:ellipsis; overflow:hidden; white-space:nowrap;">${parsed.name}</div>
                                               <a href="${parsed.data}" download="${parsed.name}" style="font-size: 12px; color: inherit; text-decoration:underline;">Tải xuống</a>
                                           </div>
                                       </div>`;
                    }
                }
            }
        } catch(e) {}

        if (msg.isMine) {
            history.insertAdjacentHTML('beforeend', `
                <div class="message-group sent">
                    <div class="message-content">
                        <div class="message-bubble">
                            ${forwardedHeader}
                            ${contentHtml}
                            ${secureBadge}
                            ${actionsHtml}
                        </div>
                        <span class="message-time">${msg.status === 'error' ? statusHtml : `${statusHtml} Vừa xong`}</span>
                    </div>
                </div>
            `);
        } else {
            history.insertAdjacentHTML('beforeend', `
                <div class="message-group received">
                    <img src="${avatarSrc}" class="avatar-small">
                    <div class="message-content">
                        <span class="sender-name">${msg.sender}</span>
                        <div class="message-bubble">
                            ${forwardedHeader}
                            ${contentHtml}
                            ${secureBadge}
                            ${actionsHtml}
                        </div>
                    </div>
                </div>
            `);
        }
    });
    history.scrollTop = history.scrollHeight;
}

function updateMessageStatus(chatId, seq, status) {
    if (!chatData[chatId]) return;
    const msg = chatData[chatId].find(m => m.seq == seq);
    if (msg) {
        msg.status = status;
        if (currentActiveChat === chatId) renderChatHistory(chatId);
    }
}

function updateSidebar() {
    const container = document.querySelector('.chat-items-container');
    if (!container) return;
    
    container.innerHTML = '';
    
    // Render Network Broadcast channel
    const isGlobalActive = currentActiveChat === 'NETWORK_BROADCAST' ? 'active' : '';
    container.insertAdjacentHTML('beforeend', `
        <div class="chat-item ${isGlobalActive}" onclick="window.switchChat('NETWORK_BROADCAST', true)" style="cursor:pointer; background-color: var(--hover-bg);">
            <div class="chat-avatar" style="background:#f25858;color:white;display:flex;align-items:center;justify-content:center;border-radius:50%;width:40px;height:40px;"><i class="fa-solid fa-bullhorn"></i></div>
            <div class="chat-info">
                <div class="chat-name" style="font-weight: 600; color: #f25858;">📢 Phát thanh toàn mạng</div>
            </div>
        </div>
    `);

    // Render Rooms
    joinedRooms.forEach((roomName, roomKey) => {
        const isActive = currentActiveChat === roomKey ? 'active' : '';
        container.insertAdjacentHTML('beforeend', `
            <div class="chat-item ${isActive}" onclick="window.switchChat('${roomKey}', true)" style="cursor:pointer; display:flex; justify-content:space-between; align-items:center; position:relative;">
                <div style="display:flex; align-items:center; gap:14px; flex:1; min-width:0;">
                    <div class="chat-avatar" style="background:#5865F2;color:white;display:flex;align-items:center;justify-content:center;border-radius:50%;width:40px;height:40px;flex-shrink:0;"><i class="fa-solid fa-hashtag"></i></div>
                    <div class="chat-info" style="min-width:0;">
                        <div class="chat-name" style="white-space:nowrap; overflow:hidden; text-overflow:ellipsis;">${roomName}</div>
                    </div>
                </div>
                <!-- 3-dot Button -->
                <div class="room-menu-btn" onclick="window.toggleRoomMenu(event, '${roomKey}')" style="padding: 6px; cursor: pointer; color: var(--text-muted); z-index: 5;"><i class="fa-solid fa-ellipsis-vertical"></i></div>
            </div>
        `);
    });

    // Render Peers
    knownPeers.forEach(peer => {
        const isActive = currentActiveChat === peer ? 'active' : '';
        const avatarSrc = window.LetterAvatar ? window.LetterAvatar.generate(peer, 40) : '';
        const peerState = peerStatuses.get(peer) || { status: 'online' };
        const isOnline = peerState.status !== 'offline';
        container.insertAdjacentHTML('beforeend', `
            <div class="chat-item ${isActive}" onclick="window.switchChat('${peer}', false)" style="cursor:pointer">
                <img src="${avatarSrc}" class="chat-avatar" style="border-radius:50%">
                <div class="chat-info">
                    <div class="chat-name">${peer}</div>
                    <div class="chat-preview" style="color:${isOnline ? 'green' : 'gray'}; font-size:12px;">${isOnline ? 'Online' : 'Offline'}</div>
                </div>
            </div>
        `);
    });
}

// Fix #4: Filter sidebar theo keyword search
function filterSidebar(query) {
    const items = document.querySelectorAll('.chat-item');
    items.forEach(item => {
        const name = item.querySelector('.chat-name')?.textContent?.toLowerCase() || '';
        item.style.display = name.includes(query) ? 'flex' : 'none';
    });
}

// Fix #9: Cập nhật Right Panel hiển thị Room Members thật
async function updateRightPanel() {
    const memberList = document.querySelector('.member-list');
    const rightPanelTitle = document.querySelector('.right-header h2');
    
    if (!memberList) return;
    
    memberList.innerHTML = '';

    if (!currentActiveChat) {
        memberList.innerHTML = '<p style="color:var(--text-muted);font-size:13px;">Chọn một phòng hoặc người để xem chi tiết</p>';
        return;
    }

    if (currentActiveChat === 'NETWORK_BROADCAST') {
        if (rightPanelTitle) rightPanelTitle.textContent = 'Phát thanh toàn mạng';
        memberList.innerHTML = '<p style="color:var(--text-muted);font-size:13px;padding: 10px;">Tin nhắn trong kênh này sẽ được gửi tới tất cả người dùng đang kết nối trên mạng, không phân biệt phòng chat.</p>';
        return;
    }

    if (isGroupChat) {
        // Lấy danh sách members từ backend
        if (rightPanelTitle) rightPanelTitle.textContent = `Chi tiết phòng`;
        
        try {
            const members = await window.p2pAPI.getRoomMembers(currentActiveChat);
            if (members && members.length > 0) {
                members.forEach(memberId => {
                    const avatarSrc = window.LetterAvatar ? window.LetterAvatar.generate(memberId, 36) : '';
                    const isSelf = memberId === myNodeId;
                    memberList.insertAdjacentHTML('beforeend', `
                        <div class="member">
                            <img src="${avatarSrc}" class="avatar">
                            <div class="member-details">
                                <span class="member-name">${memberId}${isSelf ? ' (Bạn)' : ''}</span>
                                <span class="member-status" style="color:var(--success);">Online</span>
                            </div>
                        </div>
                    `);
                });
            } else {
                memberList.innerHTML = '<p style="color:var(--text-muted);font-size:13px;">Chưa có thành viên nào</p>';
            }
        } catch (e) {
            memberList.innerHTML = '<p style="color:var(--text-muted);font-size:13px;">Không thể tải danh sách</p>';
        }
    } else {
        // Direct chat — hiển thị thông tin peer
        if (rightPanelTitle) rightPanelTitle.textContent = 'Thông tin người dùng';
        const avatarSrc = window.LetterAvatar ? window.LetterAvatar.generate(currentActiveChat, 36) : '';
        const peerState = peerStatuses.get(currentActiveChat) || { status: 'offline' };
        const isOnline = peerState.status !== 'offline';
        memberList.insertAdjacentHTML('beforeend', `
            <div class="member">
                <img src="${avatarSrc}" class="avatar">
                <div class="member-details">
                    <span class="member-name">${currentActiveChat}</span>
                    <span class="member-status" style="color:${isOnline ? 'var(--success)' : 'var(--text-muted)'};">${isOnline ? 'Online' : 'Offline'}</span>
                </div>
            </div>
        `);
    }
}

// ==================== ROOM CONTEXT MENU ====================
let activeMenuRoomKey = null;

window.toggleRoomMenu = function(event, roomKey) {
    event.stopPropagation();
    const menu = document.getElementById('room-context-menu');
    if (!menu) return;

    if (menu.style.display === 'block' && activeMenuRoomKey === roomKey) {
        menu.style.display = 'none';
        return;
    }

    activeMenuRoomKey = roomKey;
    
    // Cập nhật text cho menu Tắt Thông báo
    const btnMute = document.getElementById('menu-mute-room');
    if (btnMute) {
        if (mutedRooms.has(activeMenuRoomKey)) {
            btnMute.innerHTML = '<i class="fa-solid fa-bell"></i> Bật thông báo';
        } else {
            btnMute.innerHTML = '<i class="fa-solid fa-bell-slash"></i> Tắt thông báo';
        }
    }

    // Đặt vị trí menu ngay cạnh nút 3 chấm
    const rect = event.currentTarget.getBoundingClientRect();
    menu.style.left = `${rect.left - 110}px`;
    menu.style.top = `${rect.bottom + 5}px`;
    menu.style.display = 'block';
};

// Đóng menu khi click bất kỳ đâu
document.addEventListener('click', () => {
    const menu = document.getElementById('room-context-menu');
    if (menu) menu.style.display = 'none';
});

// Gắn sự kiện cho các nút trong menu ngữ cảnh
document.addEventListener('DOMContentLoaded', () => {
    const btnCopy = document.getElementById('menu-copy-key');
    const btnLeave = document.getElementById('menu-leave-room');

    if (btnCopy) {
        btnCopy.addEventListener('click', (e) => {
            e.stopPropagation();
            if (activeMenuRoomKey) {
                navigator.clipboard.writeText(activeMenuRoomKey).then(() => {
                    alert(`📋 Đã sao chép mã phòng (Room Key): ${activeMenuRoomKey}`);
                }).catch(err => {
                    console.error('Không thể sao chép: ', err);
                });
            }
            const menu = document.getElementById('room-context-menu');
            if (menu) menu.style.display = 'none';
        });
    }

    const btnMute = document.getElementById('menu-mute-room');
    if (btnMute) {
        btnMute.addEventListener('click', (e) => {
            e.stopPropagation();
            if (activeMenuRoomKey) {
                if (mutedRooms.has(activeMenuRoomKey)) {
                    mutedRooms.delete(activeMenuRoomKey);
                } else {
                    mutedRooms.add(activeMenuRoomKey);
                }
            }
            const menu = document.getElementById('room-context-menu');
            if (menu) menu.style.display = 'none';
        });
    }

    if (btnLeave) {
        btnLeave.addEventListener('click', async (e) => {
            e.stopPropagation();
            if (activeMenuRoomKey) {
                const roomName = joinedRooms.get(activeMenuRoomKey) || activeMenuRoomKey;
                const confirmed = confirm(`Bạn có chắc muốn thoát khỏi phòng "${roomName}"?`);
                if (confirmed) {
                    await window.p2pAPI.leaveRoom(activeMenuRoomKey);
                    joinedRooms.delete(activeMenuRoomKey);
                    updateSidebar();
                    
                    // Nếu đang ở phòng vừa thoát thì chuyển về phát thanh toàn mạng
                    if (currentActiveChat === activeMenuRoomKey) {
                        window.switchChat('NETWORK_BROADCAST', true);
                    }
                }
            }
            const menu = document.getElementById('room-context-menu');
            if (menu) menu.style.display = 'none';
        });
    }
});

// ==================== FORWARD MESSAGE SYSTEM ====================
let forwardingMessageText = null;
let forwardingOriginalSender = null;

window.initiateForward = function(text, originalSender) {
    forwardingMessageText = text;
    forwardingOriginalSender = originalSender;

    const modal = document.getElementById('forward-modal');
    const listContainer = document.getElementById('forward-destinations-list');
    if (!modal || !listContainer) return;

    listContainer.innerHTML = '';

    let hasDestinations = false;

    // Render Rooms
    joinedRooms.forEach((roomName, roomKey) => {
        hasDestinations = true;
        listContainer.insertAdjacentHTML('beforeend', `
            <div class="forward-dest-item" onclick="window.executeForward('${roomKey}', true)">
                <div style="display:flex; align-items:center; gap:10px;">
                    <span style="background:#5865F2; color:white; width:32px; height:32px; border-radius:50%; display:flex; align-items:center; justify-content:center; font-size:12px;"><i class="fa-solid fa-hashtag"></i></span>
                    <span style="font-weight:600; font-size:13px; color:var(--text-dark);">${roomName}</span>
                </div>
                <button class="btn btn-primary" style="padding: 4px 10px; font-size: 11px; border-radius: 4px; background:var(--primary); border:none; color:white; cursor:pointer;">Gửi</button>
            </div>
        `);
    });

    // Render Peers
    knownPeers.forEach(peerId => {
        if (peerId !== myNodeId) {
            hasDestinations = true;
            listContainer.insertAdjacentHTML('beforeend', `
                <div class="forward-dest-item" onclick="window.executeForward('${peerId}', false)">
                    <div style="display:flex; align-items:center; gap:10px;">
                        <span style="background:#2ecc71; color:white; width:32px; height:32px; border-radius:50%; display:flex; align-items:center; justify-content:center; font-size:12px;"><i class="fa-solid fa-user"></i></span>
                        <span style="font-weight:600; font-size:13px; color:var(--text-dark); font-family:monospace;">${peerId}</span>
                    </div>
                    <button class="btn btn-primary" style="padding: 4px 10px; font-size: 11px; border-radius: 4px; background:var(--primary); border:none; color:white; cursor:pointer;">Gửi</button>
                </div>
            `);
        }
    });

    if (!hasDestinations) {
        listContainer.innerHTML = '<p style="color:var(--text-muted); font-size:13px; text-align:center; padding: 20px 0;">Không tìm thấy phòng hoặc peer nào trực tuyến để chuyển tiếp.</p>';
    }

    modal.style.display = 'flex';
};

window.executeForward = async function(targetId, isGroup) {
    const modal = document.getElementById('forward-modal');
    if (modal) modal.style.display = 'none';

    if (!forwardingMessageText || !forwardingOriginalSender) return;

    // Đóng gói payload JSON chuyển tiếp (Telegram-style)
    const payloadObj = {
        text: forwardingMessageText,
        forwardedFrom: forwardingOriginalSender
    };
    const payloadStr = JSON.stringify(payloadObj);

    // Lưu vào model chatData cục bộ để hiển thị ngay lập tức
    if (!chatData[targetId]) chatData[targetId] = [];
    
    // Gửi đi
    if (isGroup) {
        await window.p2pAPI.sendRoom(targetId, payloadStr);
        chatData[targetId].push({
            sender: myNodeId,
            text: forwardingMessageText,
            isMine: true,
            seq: Date.now().toString(),
            status: 'sent',
            isEncrypted: true,
            ciphertext: 'Tin nhắn chuyển tiếp được tái mã hóa tự động.',
            forwardedFrom: forwardingOriginalSender
        });
    } else {
        const localSeq = Date.now().toString();
        const success = await window.p2pAPI.sendDm(targetId, payloadStr, localSeq);
        chatData[targetId].push({
            sender: myNodeId,
            text: forwardingMessageText,
            isMine: true,
            seq: localSeq,
            status: success ? 'read' : 'error',
            isEncrypted: true,
            ciphertext: 'Tin nhắn chuyển tiếp được tái mã hóa tự động.',
            forwardedFrom: forwardingOriginalSender
        });
    }

    // Phát âm thanh gửi tin nhắn
    soundSend.currentTime = 0;
    soundSend.play().catch(e => console.log(e));

    // Chuyển ngay đến phòng/peer vừa được chuyển tiếp để xem kết quả trực quan
    window.switchChat(targetId, isGroup);
    
    // Reset biến tạm
    forwardingMessageText = null;
    forwardingOriginalSender = null;
};

// Đóng forward modal khi click nút Hủy hoặc nút X
document.addEventListener('DOMContentLoaded', () => {
    const modal = document.getElementById('forward-modal');
    const closeBtn = document.querySelector('.close-forward-btn');
    const cancelBtn = document.querySelector('.cancel-forward-btn');

    const hideForwardModal = () => {
        if (modal) modal.style.display = 'none';
        forwardingMessageText = null;
        forwardingOriginalSender = null;
    };

    if (closeBtn) closeBtn.addEventListener('click', hideForwardModal);
    if (cancelBtn) cancelBtn.addEventListener('click', hideForwardModal);
});
