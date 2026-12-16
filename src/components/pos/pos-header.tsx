"use client";

import { Activity, Flag, Clock, Receipt, BarChart3, Settings, RefreshCw, ChevronDown, History, LogOut, Maximize, Minimize } from "lucide-react";
import { useEffect, useId, useRef, useState, useSyncExternalStore } from "react";
import { actions, roleLabels, type Operator, type OperatorAction } from "@/lib/pos/model";
import { Avatar, Brand } from "../brand";
import { closingInFlight, leave } from "./closing-guard";
import { ShiftTimer } from "./shift-timer";
import "./header.css";
import { t, type MessageKey } from "@/lib/i18n";

type Capabilities = {canReconcile:boolean;canClose:boolean;canHistory:boolean;canReport:boolean;canOpenShifts:boolean};
const noPermissions:Capabilities = {canReconcile:false,canClose:false,canHistory:false,canReport:false,canOpenShifts:false};
function subscribeFullscreen(listener: () => void) {
  document.addEventListener("fullscreenchange", listener);
  return () => document.removeEventListener("fullscreenchange", listener);
}
export function PosHeader({ user, shiftStarted, onHistory, onAction, onLogout, loggingOut, onFullscreen }: {
  user: Operator; shiftStarted: string; onHistory: () => void;
  onAction: (action: OperatorAction) => void; onLogout: () => void;
  loggingOut: boolean; onFullscreen: () => void;
}) {
  const [connection,setConnection]=useState<"connected"|"disconnected"|"reconnecting">("reconnecting");
  const [capabilities,setCapabilities]=useState<Capabilities>(noPermissions);
  const [revision,setRevision]=useState(0);
  const [blocked,setBlocked]=useState(false);
  const fullscreen = useSyncExternalStore(subscribeFullscreen, () => Boolean(document.fullscreenElement), () => false);
  const [fullscreenError, setFullscreenError] = useState<MessageKey | "">("");
  const menuId = useId();
  const menuRef = useRef<HTMLDivElement>(null);
  useEffect(()=>{
    const controller=new AbortController();let pending=false;
    async function check(){
      if(pending)return;
      pending=true;
      try {
        const response=await fetch('/api/terminal?view=health',{cache:'no-store',signal:controller.signal});
        if(response.status===401){if(!closingInFlight())leave('/');return}
        if(!response.ok)throw Error('connection');
        const data=await response.json();
        if(!controller.signal.aborted){setConnection(data.connected?'connected':'disconnected');setBlocked(Boolean(data.blocked));}
      }catch{if(!controller.signal.aborted)setConnection('disconnected')}
      finally{pending=false}
    }
    async function permissions(){
      try {
        const response=await fetch('/api/terminal?view=capabilities',{cache:'no-store',signal:controller.signal});
        if(!response.ok)throw Error('permissions');
        const data=await response.json();
        if(!controller.signal.aborted)setCapabilities({canReconcile:data.canReconcile===true,canClose:data.canClose===true,canHistory:data.canHistory===true,canReport:data.canReport===true,canOpenShifts:data.canOpenShifts===true});
      }catch{if(!controller.signal.aborted)setCapabilities(noPermissions)}
    }
    void check();void permissions();
    const interval=setInterval(()=>{if(document.visibilityState==='visible')void check()},30000);
    const offline=()=>setConnection('disconnected');
    const online=()=>{setConnection('reconnecting');void check();void permissions()};
    window.addEventListener('online',online);window.addEventListener('offline',offline);
    return()=>{controller.abort();clearInterval(interval);window.removeEventListener('online',online);window.removeEventListener('offline',offline)};
  },[revision]);
  const menuIcons={shift:Activity,closeShift:Flag,openShifts:Clock,fiscal:Receipt,report:BarChart3,settings:Settings};
  const menu:OperatorAction[]=['shift',...((capabilities.canReconcile||capabilities.canClose)?['closeShift' as const]:[]),...(capabilities.canOpenShifts?['openShifts' as const]:[]),'fiscal',...(capabilities.canReport?['report' as const]:[]),'settings'];
  async function toggleFullscreen() {
    setFullscreenError("");
    try { if (fullscreen) await document.exitFullscreen(); else await document.documentElement.requestFullscreen(); }
    catch { setFullscreenError("header.fullscreenUnavailable"); }
    finally { onFullscreen(); }
  }
  function refresh(){setConnection('reconnecting');setRevision(n=>n+1);window.dispatchEvent(new Event('nota:refresh'));}
  const statusLabel=connection==='connected'?t("header.connected"):connection==='reconnecting'?t("settings.checking"):t("header.disconnected");
  const FullscreenIcon=fullscreen?Minimize:Maximize;
  const fullscreenLabel=fullscreen?t("header.exitFullscreen"):t("header.fullscreen");
  const role = t(roleLabels[user.role]);
  return <header className="pos-header ph">
    <div className="ph-row">
      <div className="ph-identity">
        <Brand register/>
        <div className="ph-session">
          <strong title={user.name}>{user.name}</strong>
          <span><span className="ph-role">{role}</span><ShiftTimer started={shiftStarted}/></span>
        </div>
      </div>
      <div className="ph-tools">
        {capabilities.canHistory&&<button type="button" onClick={onHistory} className="ph-icon" aria-label={t("nav.history")} title={t("nav.history")}><History size={20}/></button>}
        <button type="button" onClick={()=>void toggleFullscreen()} className="ph-icon" aria-label={fullscreenLabel} title={fullscreenLabel}><FullscreenIcon size={20}/></button>
        <button type="button" onClick={refresh} className="ph-icon" title={t("header.refresh")} aria-label={t("header.refresh")}><RefreshCw size={20}/></button>
        <span role="status" className="ph-status" data-connection={connection} title={statusLabel}><span aria-hidden="true" className="ph-dot"/><span className="ph-status-label">{statusLabel}</span></span>
        <span className="ph-divider" aria-hidden="true"/>
        <button type="button" popoverTarget={menuId} className="operator-trigger ph-operator" aria-label={t("header.userMenu", { name: user.name })}>
          <Avatar name={user.name}/>
          <ChevronDown size={16} aria-hidden="true"/>
        </button>
        <div id={menuId} ref={menuRef} popover="auto" className="operator-menu ph-menu">
          {menu.map(action=>{const Icon=menuIcons[action];return <button type="button" key={action} className="ph-menu-action" onClick={()=>{menuRef.current?.hidePopover();onAction(action)}}><Icon size={18} aria-hidden="true"/>{t(actions[action])}</button>})}
        </div>
        <button type="button" disabled={loggingOut} onClick={onLogout} className="ph-icon ph-logout" title={t("header.signOut")} aria-label={t("header.signOut")}><LogOut size={20}/></button>
      </div>
    </div>
    {blocked&&<p role="alert" className="pos-alert alert-warning">{t("header.previousShift")}</p>}
    {fullscreenError&&<p role="status" className="pos-alert alert-warning">{t(fullscreenError)}</p>}
  </header>;
}
