const express = require("express");
const http = require("http");
const { Server } = require("socket.io");
const crypto = require("crypto");

const app = express();
const server = http.createServer(app);
const io = new Server(server);
app.use(express.static("public"));

const rooms = new Map();
const SIZE = 9;
const dirs = [[0,-1],[1,0],[0,1],[-1,0]];
const code = () => Math.random().toString(36).slice(2,6).toUpperCase();

function makeBoard() {
  const b = Array.from({length:SIZE}, (_,y) =>
    Array.from({length:SIZE}, (_,x) => ({
      wall: x===0 || y===0 || x===SIZE-1 || y===SIZE-1 ||
        (x%2===0 && y%2===0 && Math.random()<0.72),
      item: null, trap: false
    }))
  );
  // Keep starting corners and central routes accessible.
  [[1,1],[7,1],[1,7],[7,7],[4,4],[4,3],[3,4],[5,4],[4,5]].forEach(([x,y]) => b[y][x].wall=false);
  const spots = [[4,2],[2,4],[6,4],[4,6],[2,2],[6,6]];
  spots.sort(()=>Math.random()-.5).slice(0,3).forEach(([x,y])=>b[y][x].item="artifact");
  return b;
}
function publicState(room, socketId) {
  const me = room.players.find(p=>p.id===socketId);
  return {
    code: room.code, phase: room.phase, round: room.round, current: room.current,
    board: room.board.map(row=>row.map(c=>({wall:c.wall, item:c.item, trap:c.trap}))),
    players: room.players.map(p=>({id:p.id,name:p.name,x:p.x,y:p.y,artifacts:p.artifacts,alive:p.alive})),
    me: me ? {id:me.id, actions:me.actions, artifacts:me.artifacts} : null,
    log: room.log.slice(-8), winner: room.winner
  };
}
function emitRoom(room) {
  room.players.forEach(p=>io.to(p.id).emit("state", publicState(room,p.id)));
}
function say(room, msg) { room.log.push(msg); if(room.log.length>30) room.log.shift(); }
function start(room) {
  room.phase="playing"; room.round=1; room.current=0;
  room.board=makeBoard();
  const starts=[[1,1],[7,1],[1,7],[7,7],[4,1],[4,7]];
  room.players.forEach((p,i)=>{p.x=starts[i][0];p.y=starts[i][1];p.actions=2;p.artifacts=0;p.alive=true;});
  say(room,"Лабиринт пробудился. Найдите три артефакта и выход!");
  emitRoom(room);
}
function nextTurn(room) {
  if(room.winner) return;
  let tries=0;
  do { room.current=(room.current+1)%room.players.length; tries++; }
  while(!room.players[room.current].alive && tries<room.players.length);
  if(room.current===0) room.round++;
  room.players[room.current].actions=2;
  if(room.round>12) {
    const ranked=[...room.players].sort((a,b)=>b.artifacts-a.artifacts);
    room.winner=ranked[0].id; room.phase="ended";
    say(room,"Время вышло! Побеждает "+ranked[0].name+".");
  }
  emitRoom(room);
}
function currentPlayer(room,socketId) {
  return room.players[room.current] && room.players[room.current].id===socketId;
}
function spend(p,n=1){p.actions-=n;}
function inside(x,y){return x>0&&y>0&&x<SIZE-1&&y<SIZE-1;}
function occupied(room,x,y,except){return room.players.some(p=>p.id!==except&&p.alive&&p.x===x&&p.y===y);}
function revealItem(room,p) {
  const cell=room.board[p.y][p.x];
  if(cell.item==="artifact"){p.artifacts++;cell.item=null;say(room,p.name+" нашёл древний артефакт!");}
  if(cell.trap){cell.trap=false;p.actions=0;say(room,p.name+" попал в ловушку и потерял оставшиеся действия!");}
  if(p.artifacts>=3 && p.x===4 && p.y===7){
    room.winner=p.id;room.phase="ended";say(room,p.name+" собрал три артефакта и нашёл выход!");
  }
}
io.on("connection", socket=>{
  socket.on("create", name=>{
    let c; do{c=code()}while(rooms.has(c));
    const room={code:c,phase:"lobby",round:0,current:0,players:[],board:[],log:[],winner:null};
    room.players.push({id:socket.id,name:String(name||"Игрок").slice(0,18),x:1,y:1,actions:2,artifacts:0,alive:true});
    rooms.set(c,room);socket.join(c);socket.emit("joined",{code:c});emitRoom(room);
  });
  socket.on("join", ({code:c,name})=>{
    const room=rooms.get(String(c||"").toUpperCase());
    if(!room)return socket.emit("errorMsg","Комната не найдена.");
    if(room.phase!=="lobby")return socket.emit("errorMsg","Игра уже началась.");
    if(room.players.length>=6)return socket.emit("errorMsg","В комнате уже 6 игроков.");
    if(room.players.some(p=>p.id===socket.id))return;
    room.players.push({id:socket.id,name:String(name||"Игрок").slice(0,18),x:1,y:1,actions:2,artifacts:0,alive:true});
    socket.join(room.code);socket.emit("joined",{code:room.code});emitRoom(room);
  });
  socket.on("start",()=>{
    const room=[...rooms.values()].find(r=>r.players.some(p=>p.id===socket.id));
    if(!room||room.players[0].id!==socket.id)return;
    if(room.players.length<5)return socket.emit("errorMsg","Нужно минимум 5 игроков.");
    if(room.phase==="lobby")start(room);
  });
  socket.on("act",({type,x,y})=>{
    const room=[...rooms.values()].find(r=>r.players.some(p=>p.id===socket.id));
    if(!room||room.phase!=="playing"||!currentPlayer(room,socket.id))return;
    const p=room.players.find(p=>p.id===socket.id);
    if(p.actions<=0)return;
    if(type==="move"){
      const dx=x-p.x,dy=y-p.y;
      if(Math.abs(dx)+Math.abs(dy)!==1||!inside(x,y)||room.board[y][x].wall||occupied(room,x,y,p.id))return;
      p.x=x;p.y=y;spend(p);revealItem(room,p);
      say(room,p.name+" переместился.");
    } else if(type==="wall"){
      if(!inside(x,y)||Math.abs(x-p.x)+Math.abs(y-p.y)>2||room.board[y][x].item||room.players.some(q=>q.x===x&&q.y===y))return;
      room.board[y][x].wall=!room.board[y][x].wall;spend(p);
      say(room,p.name+(room.board[y][x].wall?" поставил стену.":" открыл проход."));
    } else if(type==="trap"){
      if(!inside(x,y)||Math.abs(x-p.x)+Math.abs(y-p.y)>1||room.board[y][x].wall||room.board[y][x].trap)return;
      room.board[y][x].trap=true;spend(p);say(room,p.name+" установил ловушку.");
    } else if(type==="pass"){
      spend(p,2);say(room,p.name+" пропускает ход.");
    } else return;
    if(room.winner){emitRoom(room);return;}
    if(p.actions<=0)nextTurn(room);else emitRoom(room);
  });
  socket.on("disconnect",()=>{
    for(const room of rooms.values()){
      const idx=room.players.findIndex(p=>p.id===socket.id);
      if(idx>=0){room.players.splice(idx,1);if(room.players.length===0)rooms.delete(room.code);else{if(room.current>=room.players.length)room.current=0;emitRoom(room);}}
    }
  });
});
const port=process.env.PORT||3000;
server.listen(port,()=>console.log("Game running on "+port));
