import {createContext,useContext,useEffect,useState,type ReactNode} from "react";
import type {Account} from "../../routes/team";
import {request} from "./ui";

type Session={token:string;account:Account};
const key="th_team_session";
const Team=createContext<{session:Session|null;checking:boolean;login:(s:Session)=>void;logout:()=>void}|null>(null);
export function useTeam(){
  const team=useContext(Team);
  if(!team)throw new Error("Team provider missing");
  return team;
}
export function TeamProvider({children}:{children:ReactNode}) {
  const [session,setSession]=useState<Session|null>(null);
  const [checking,setChecking]=useState(true);
  useEffect(()=>{
    let version=0;
    function restore(){
      const id=++version;
      let saved:string|null=null;
      try {saved=localStorage.getItem(key);}catch{}
      setSession(null);
      if(!saved){setChecking(false);return;}
      setChecking(true);
      const token=saved;
      request<Account>(token,"").then(account=>{
        if(version===id)setSession({token,account});
      }).catch(()=>{}).finally(()=>{if(version===id)setChecking(false);});
    }
    const changed=(e:StorageEvent)=>{if(e.key===key||e.key===null)restore();};
    restore();
    window.addEventListener("storage",changed);
    return ()=>{version++;window.removeEventListener("storage",changed);};
  },[]);
  function login(s:Session){
    try{localStorage.setItem(key,s.token);}catch{}
    setSession(s);
  }
  function logout(){
    try{localStorage.removeItem(key);}catch{}
    setSession(null);
    if(session)void request(session.token,"/logout","POST").catch(()=>{});
  }
  return <Team.Provider value={{session,checking,login,logout}}>{children}</Team.Provider>;
}

export const sections=[
  ["mine","我的关注","home"],["sources","信源与监测","layers"],["ledger","产业台账","trend"],
  ["wiki","情报 Wiki","network"],["reports","研究报告","file-text"]
] as const;
