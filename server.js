const express = require("express");
const http = require("http");
const { Server } = require("socket.io");
const crypto = require("crypto");
const { createClient } = require("@supabase/supabase-js");

const app = express();
const server = http.createServer(app);
const io = new Server(server);

app.use(express.static("public"));

const supabase = createClient(
  process.env.SUPABASE_URL,
  process.env.SUPABASE_SECRET_KEY,
  { auth: { persistSession: false } }
);

const rooms = new Map();
const waitingQueue = [];

function makeCode() {
  return crypto.randomBytes(3).toString("hex").toUpperCase();
}

function removeFromQueue(socket) {
  const index = waitingQueue.indexOf(socket);
  if (index !== -1) waitingQueue.splice(index, 1);
}

function createChatRoom(a, b) {
  const roomId = crypto.randomUUID();

  rooms.set(roomId, new Set([a.id, b.id]));

  for (const socket of [a, b]) {
    socket.join(roomId);
    socket.data.room = roomId;
    socket.data.roomType = "random";
  }

  a.emit("matchFound", {
    username: b.data.username,
    roomId
  });

  b.emit("matchFound", {
    username: a.data.username,
    roomId
  });
}

function leaveRoom(socket) {
  const room = socket.data.room;
  if (!room) return;

  socket.to(room).emit("partnerLeft");

  const members = rooms.get(room);

  if (members) {
    members.delete(socket.id);
    if (members.size === 0) rooms.delete(room);
  }

  socket.leave(room);
  socket.data.room = null;
  socket.data.roomType = null;
}

io.on("connection", (socket) => {

  socket.data.senderId = crypto.randomUUID();

  socket.on("findStranger", (username) => {
    if (
      typeof username !== "string" ||
      !username.trim() ||
      username.trim().length > 20
    ) {
      return socket.emit("matchError", "Enter a valid username.");
    }

    if (socket.data.room) leaveRoom(socket);

    removeFromQueue(socket);
    socket.data.username = username.trim();

    const partnerIndex = waitingQueue.findIndex(
      s => s.connected &&
      s.id !== socket.id &&
      !s.data.room
    );

    if (partnerIndex === -1) {
      waitingQueue.push(socket);
      socket.emit("waitingForStranger");
      return;
    }

    const partner = waitingQueue.splice(partnerIndex, 1)[0];

    createChatRoom(partner, socket);
  });

  socket.on("cancelSearch", () => {
    removeFromQueue(socket);
    socket.emit("searchCancelled");
  });

  socket.on("createRoom", (username, callback) => {
    if (
      typeof username !== "string" ||
      !username.trim() ||
      username.trim().length > 20
    ) {
      return callback({ error: "Invalid username" });
    }

    let code;
    do {
      code = makeCode();
    } while (rooms.has(code));

    rooms.set(code, new Set([socket.id]));

    socket.join(code);
    socket.data.room = code;
    socket.data.roomType = "private";
    socket.data.username = username.trim();

    callback({ code });
  });

  socket.on("joinRoom", ({ code, username }, callback) => {
    code = String(code || "").toUpperCase().trim();

    if (
      !/^[A-F0-9]{6}$/.test(code) ||
      typeof username !== "string" ||
      !username.trim() ||
      username.trim().length > 20
    ) {
      return callback({ error: "Invalid details" });
    }

    const room = rooms.get(code);

    if (!room) {
      return callback({ error: "Room not found" });
    }

    if (room.size >= 2) {
      return callback({ error: "Room is full" });
    }

    room.add(socket.id);
    socket.join(code);

    socket.data.room = code;
    socket.data.roomType = "private";
    socket.data.username = username.trim();

    callback({ success: true });

    socket.to(code).emit("partnerJoined", username.trim());
  });

  socket.on("sendMessage", async (message) => {
    const room = socket.data.room;

    if (!room || !rooms.has(room)) return;
    if (typeof message !== "string") return;

    message = message.trim().slice(0, 1000);
    if (!message) return;

    const { error } = await supabase
      .from("messages")
      .insert({
        room_id: room,
        sender_id: socket.data.senderId,
        message
      });

    if (error) {
      console.error("Message save error:", error.message);
      socket.emit("messageError", "Message could not be saved.");
      return;
    }

    socket.to(room).emit("newMessage", {
      username: socket.data.username,
      message
    });
  });

  socket.on("leaveRoom", () => {
    removeFromQueue(socket);
    leaveRoom(socket);
  });

  socket.on("disconnect", () => {
    removeFromQueue(socket);
    leaveRoom(socket);
  });
});

const PORT = process.env.PORT || 3000;

server.listen(PORT, "0.0.0.0", () => {
  console.log(`StrangerTalk running on port ${PORT}`);
});
