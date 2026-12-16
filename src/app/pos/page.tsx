import { Suspense } from "react";
import { redirect } from "next/navigation";
import { connection } from "next/server";
import { PosApp } from "@/components/pos/pos-app";
import { Loading } from "@/components/loading";
import { current } from "@/server/session";
import { activeTill } from "@/server/terminal";
import { catalogCurrency } from "@/server/catalog";
import { operatorRoles } from "@/server/native";
import { Failure } from "@/server/erp";
import "./register.css";

async function Register() {
  await connection();
  const data = await registerData();
  return <PosApp {...data} />;
}

async function registerData() {
  try {
    const session = await current();
    const { flow, roles: contextRoles, till } = await activeTill(session);
    const [roles, currency] = await Promise.all([
      contextRoles ?? operatorRoles(session.sid, session.user),
      catalogCurrency(session.sid, till.name),
    ]);
    const manager = roles.some(role =>
      ["Administrator", "System Manager", "Accounts Manager", "Sales Manager", "POS Manager"].includes(role));
    return {
      user: { id: flow.user, roles, name: flow.name, role: manager ? "manager" as const : "cashier" as const },
      profile: till.name,
      shift: till.shift,
      currency,
    };
  } catch (error) {
    if (error instanceof Failure && [401, 409].includes(error.status)) redirect("/");
    throw error;
  }
}

export default function Pos() {
  return (
    <Suspense fallback={<Loading />}>
      <Register />
    </Suspense>
  );
}
