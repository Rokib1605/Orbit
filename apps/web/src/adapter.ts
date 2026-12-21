import {
  fresh,
  view,
  apply,
  type Command,
  type Profile,
} from "../../../packages/contracts/model.ts";
export const local = location.protocol === "file:";
const sample = fresh();
let token = local ? "" : sessionStorage.getItem("pilot") || "";
let chosen = "rokib";
async function post(path: string, data: object, key = token) {
  const response = await fetch("/" + path, {
    method: "POST",
    headers: {
      Authorization: "Bearer " + key,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(data),
  });
  const body = await response.json();
  if (response.status === 401) throw Error("Session ended");
  if (!response.ok) throw Error(body.error || "Unavailable");
  return body;
}
export async function login(id?: string) {
  if (local) {
    chosen = id || chosen;
    return;
  }
  if (!id && token) return;
  const old = token;
  token = (await post("session", { id: id || "rokib" })).token;
  sessionStorage.setItem("pilot", token);
  if (old)
    post("state", {}, old)
      .then((x) =>
        post(
          "action",
          { kind: "revoke", id: x.devices.find((d: any) => d.current).id },
          old,
        ),
      )
      .catch(() => {});
}
export async function snapshot(
  version = -1,
  command?: Command,
): Promise<Profile | null> {
  if (!local)
    return command ? post("action", command) : post("state", { version });
  if (command) apply(sample, chosen, command);
  return {
    ...structuredClone(view(sample, chosen)),
    devices: [{ id: "solo", label: "Local preview", current: true }],
  };
}
