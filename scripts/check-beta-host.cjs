const {test}=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs");
const os=require("node:os");
const path=require("node:path");
const {configuration,credential}=require("./run-beta-host.cjs");

const conf={
  HOME:"/nonexistent",
  STATE_DIRECTORY:"/var/lib/0xfour",
  CREDENTIALS_DIRECTORY:"/run/credentials/0xfour-app.service",
  ZEROXFOUR_WEB_ORIGIN:"https://beta.example.org",
  ZEROXFOUR_WEB_SHA256:"a".repeat(64),
  ZEROXFOUR_ACCESS_HASH:"must not leak into app",
  ZEROXFOUR_TESTNET_OWNER_KEY:"must not reach either service",
  ZEROXFOUR_TESTNET_SIGNER_KEY:"do not trust inherited keys",
  NODE_OPTIONS:"--import untrusted",
};
test("each service receives only its own credentials and approved settings",()=>{
  const reads=[];
  const read=(dir,name,pattern)=>{
    assert.equal(dir,conf.CREDENTIALS_DIRECTORY);
    reads.push(name);
    const synthetic=name==="access-hash"?"$2a$12$"+"a".repeat(53)
      :"0x"+(name==="testnet-signer"?"a":"b").repeat(64);
    assert.match(synthetic,pattern);
    return synthetic;
  };
  const app=configuration("app",conf,read);
  assert.deepEqual(reads,["testnet-signer","testnet-relayer"]);
  assert.equal(app.ZEROXFOUR_STATE_DIR,conf.STATE_DIRECTORY);
  assert.equal(app.ZEROXFOUR_WEB_SHA256,conf.ZEROXFOUR_WEB_SHA256);
  assert.ok(path.isAbsolute(app.ZEROXFOUR_WEB_RELEASE));
  for(const name of ["ZEROXFOUR_ACCESS_HASH","ZEROXFOUR_TESTNET_OWNER_KEY","NODE_OPTIONS","CREDENTIALS_DIRECTORY"])
    assert.equal(name in app,false);
  reads.length=0;
  const gateway=configuration("gateway",conf,read);
  assert.deepEqual(reads,["access-hash"]);
  assert.equal(gateway.XDG_DATA_HOME,"/var/lib/0xfour/data");
  for(const name of ["ZEROXFOUR_TESTNET_SIGNER_KEY","ZEROXFOUR_TESTNET_RELAYER_KEY","ZEROXFOUR_WEB_SHA256","NODE_OPTIONS","CREDENTIALS_DIRECTORY"])
    assert.equal(name in gateway,false);
});

test("non-public origins, malformed release and unknown services fail before secrets are read",()=>{
  const read=()=>assert.fail("read before public config validation");
  for(const value of ["http://beta.example.org","https://beta.example.org/path","https://beta.example.org:4443","https://beta.localhost.test","https://127.0.0.1","https://user:pass@beta.example.org"])
    assert.throws(()=>configuration("app",{...conf,ZEROXFOUR_WEB_ORIGIN:value},read),/public HTTPS/);
  assert.throws(()=>configuration("app",{...conf,ZEROXFOUR_WEB_SHA256:"invalid"},read),/digest/);
  assert.throws(()=>configuration("gateway",{...conf,STATE_DIRECTORY:"relative"},read),/state directory/);
  assert.throws(()=>configuration("owner",conf,read),/app or gateway/);
});

test("mounted credentials must be bounded regular files with the correct format",t=>{
  const tmp=fs.mkdtempSync(path.join(os.tmpdir(),"four-host-spec-"));
  t.after(()=>fs.rmSync(tmp,{recursive:true,force:true}));
  const valid=path.join(tmp,"valid");
  fs.writeFileSync(valid,"sample\n");
  assert.equal(credential(tmp,"valid",/^sample$/),"sample");
  fs.symlinkSync(valid,path.join(tmp,"linked"));
  assert.throws(()=>credential(tmp,"linked",/^sample$/));
  fs.writeFileSync(path.join(tmp,"large"),"a".repeat(129));
  assert.throws(()=>credential(tmp,"large",/./));
  assert.throws(()=>credential(tmp,"valid",/^different$/));
});
