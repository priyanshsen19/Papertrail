import { redirect } from "next/navigation";

// The workspace checks the session and sends signed-out visitors to /login.
export default function Home() {
  redirect("/app");
}
