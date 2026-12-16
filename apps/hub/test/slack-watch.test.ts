import { randomUUID } from "node:crypto";
import { expect, it, vi } from "vitest";
import { messageTimestamp } from "../src/slack/watch.js";
import { SocketModeTransport, type SlackEnvelope } from "../src/slack/transport.js";
import { startHub } from "./support/harness.js";

const bound = { channel:"C0123456789", appId:"A123456789", teamId:"T123456789" };
const event = { type:"message", subtype:"bot_message", channel_type:"channel", channel:bound.channel, app_id:"A987654321",
  text:"Detta är en kommentar, inte ett uppdrag.", ts:"1780000000.123456" };
function envelope(post = {}, other = {}): SlackEnvelope {
  return { type:"events_api", envelopeId:randomUUID(), payload:{ type:"event_callback", team_id:bound.teamId,
    api_app_id:bound.appId, event:{ ...event, ...post }, ...other } };
}
it("only accepts new top-level channel posts from the configured team/app, including integrations", () => {
  const now = 1780000001000;
  expect(messageTimestamp(envelope(),bound,now)).toBe(event.ts);
  expect(messageTimestamp(envelope({subtype:undefined}),bound,now)).toBe(event.ts);
  for (const bad of [{channel:"C999999999"}, {app_id:bound.appId}, {channel_type:"im"}, {type:"app_mention"},
    {subtype:"message_deleted"}, {subtype:"message_changed"}, {thread_ts:"1780000000.000001"}, {ts:"bad"}, {ts:"1780100000.000012"}])
    expect(messageTimestamp(envelope(bad),bound,now)).toBeNull();
  for (const bad of [{team_id:"T999999999"}, {api_app_id:"A999999999"}, {type:"bad"}])
    expect(messageTimestamp(envelope({},bad),bound,now)).toBeNull();
});

it("isolates credentials and converts a burst to one wake with no user-supplied content", async () => {
  const start = vi.spyOn(SocketModeTransport.prototype,"start").mockImplementation(() => undefined);
  const t = await startHub();
  try {
    const owner = await t.login("Martin");
    const bot = await owner.createBot(t,{startWithoutApps:true});
    const created = await owner.post<{routine:{id:string}}>("/bots/"+bot.id+"/routines", {
      name:"Test", delivery:"decision", schedule:{kind:"interval",minutes:15}, task:"Kolla Slack #nyheter ("+bound.channel+")" });
    const path = "/routines/"+created.body.routine.id+"/slack-watch";
    const appToken = "xapp-1-"+bound.appId+"-00000000-abcdefghijklmnop";
    const input = {appId:bound.appId,teamId:bound.teamId,appToken};
    expect((await (await t.login("Fredrik")).post(path,input)).status).toBe(404);
    expect((await owner.post(path,{...input,appId:"A999999999"})).status).toBe(409);
    const res = await owner.post(path,input);
    expect(res.status).toBe(200);
    expect(JSON.stringify(res.body)).not.toContain(appToken);
    expect(start).toHaveBeenCalledTimes(1);
    const socket = start.mock.contexts[0] as unknown as { handlers:{onEnvelope(e: SlackEnvelope):void} };
    const wake = vi.spyOn(t.hub.ctx.routines,"wakeSlack").mockResolvedValue("queued");
    const ts = (Date.now()/1000).toFixed(6);
    for(let i=0;i<1000;++i) socket.handlers.onEnvelope(envelope({ts}));
    await vi.waitFor(()=>expect(wake).toHaveBeenCalledTimes(1),{timeout:5000});
    expect(wake.mock.calls[0]![0]).toMatchObject({ts,channel:bound.channel,botId:bot.id});
    expect(JSON.stringify(wake.mock.calls)).not.toContain(event.text);
    expect((await owner.del(path)).status).toBe(200);
    expect((await owner.get(path)).body).toMatchObject({configured:false,status:"off"});
  } finally { await t.close(); vi.restoreAllMocks(); }
});
