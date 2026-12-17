import assert from "node:assert/strict";
import { generated, mediaControl, limit, digest } from "./mp4-layout-fixture.mjs";

for (const [layout, fixture] of Object.entries(generated())) {
  for (const mode of ["normal","slow","interrupt","weak","changed"]) {
    for (const original of [true,false]) {
      if ((mode === "weak" || mode === "changed") && (original || layout !== "large")) continue;
      const result = {layout, mode, original, moovAt:fixture.at, moovEnd:fixture.end, reads:[]};
      const control = mediaControl(fixture,mode,original,result.reads,145);
      const abort = new AbortController();
      const start = performance.now();
      try {
        const response = await control(abort.signal);
        const extended = !original && layout === "large" && mode !== "weak";
        const size = extended ? fixture.end : limit;
        assert.equal(response.status,206);
        result.range = response.headers.get("content-range");
        assert.equal(result.range,"bytes 0-"+(size-1)+"/"+fixture.data.length);
        assert.equal(+response.headers.get("content-length"),size);
        if ((original && mode === "interrupt") || mode === "changed") {
          await assert.rejects(response.arrayBuffer(),original ? /Truncated/ : /mismatch/);
          result.rejected = true;
        } else {
          const body = Buffer.from(await response.arrayBuffer());
          result.sha256 = digest(body);
          assert.equal(body.length,size);
          assert.equal(result.sha256,digest(fixture.data.subarray(0,size)));
          assert.equal(result.reads.length, extended || (!original && mode === "interrupt") ? 2 : 1);
          if (result.reads.length > 1) {
            assert.equal(result.reads[1].from,result.reads[0].sent);
            assert.equal(result.reads[1].last,size-1);
            assert.equal(result.reads[1].continuation,true);
          }
          result.initialContainsMoov = size >= fixture.end;
          if (layout === "tail") {
            const tail = await control(abort.signal,"bytes="+fixture.at+"-");
            const expected = fixture.data.subarray(fixture.at);
            assert.equal(tail.status,206);
            assert.equal(tail.headers.get("content-range"),"bytes "+fixture.at+"-"+(fixture.end-1)+"/"+fixture.data.length);
            const bytes = Buffer.from(await tail.arrayBuffer());
            assert.equal(digest(bytes),digest(expected));
            result.tailSha256 = digest(bytes);
          }
        }
        result.pass = true;
      } catch (e) { result.failure = e.message; process.exitCode = 1; }
      finally { abort.abort(); result.ms = Math.round(performance.now()-start); console.log(JSON.stringify(result)); }
    }
  }
}
