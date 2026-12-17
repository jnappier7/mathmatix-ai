'use strict';
const crypto = require('node:crypto');
const {execFileSync} = require('node:child_process');
const env = process.env;
if (!/^mathmatix-workspace-stage[-a-z0-9]*\.onrender\.com$/.test(env.RENDER_EXTERNAL_HOSTNAME || '') ||
    env.RENDER_GIT_BRANCH !== 'staging/live-workspace-v2' || env.MONGO_URI ||
    !env.OPENAI_API_KEY || (env.STAGING_PASSWORD || '').length < 20) {
  throw Error('Expected isolated Render staging branch, host, AI key, access password and no external database');
}
const origin = 'https://' + env.RENDER_EXTERNAL_HOSTNAME;
Object.assign(env, {
 NODE_ENV:'production', MONGO_URI:'mongodb://127.0.0.1:27017/workspace_test',
 SESSION_SECRET:crypto.randomBytes(48).toString('hex'), BASE_URL:origin, CLIENT_URL:origin,
 WORK_BOARD:'true', LIVING_WORKSPACE:'live',
 GOOGLE_CLIENT_ID:'disabled', GOOGLE_CLIENT_SECRET:'disabled', GOOGLE_CALLBACK_URL:origin+'/disabled',
 MICROSOFT_CLIENT_ID:'disabled', MICROSOFT_CLIENT_SECRET:'disabled', MICROSOFT_CALLBACK_URL:origin+'/disabled',
 MATHPIX_APP_ID:'disabled', MATHPIX_APP_KEY:'disabled'
});
const db = require('node:fs').mkdtempSync('/tmp/ws-db-');
execFileSync('/usr/local/bin/mongod',['--dbpath',db,'--bind_ip','127.0.0.1','--wiredTigerCacheSizeGB','0.25','--fork','--logpath',db+'/db.log'],{env:{PATH:env.PATH},stdio:'inherit'});
const express = require('express');
const access = crypto.randomBytes(32).toString('hex');
const digest = s => crypto.createHash('sha256').update(s).digest();
module.exports = app => {
  app.use((req,res,next) => {
    res.set('X-Robots-Tag','noindex, nofollow');
    if (req.path === '/api/health' && req.method === 'GET') return next();
    if ((req.headers.cookie || '').split(/;\s*/).includes('__Host-stage='+access)) return next();
    res.set('Cache-Control','no-store');
    if (req.method==='POST' && req.path==='/stage-unlock') {
      return express.urlencoded({extended:false,limit:'1kb'})(req,res,()=>{
        if (!crypto.timingSafeEqual(digest(String(req.body?.password || '')),digest(env.STAGING_PASSWORD))) return res.sendStatus(403);
        res.cookie('__Host-stage',access,{secure:true,httpOnly:true,sameSite:'strict',path:'/'});
        res.redirect(303,'/');
      });
    }
    res.status(401).send('<form method="post" action="/stage-unlock"><label>Workspace staging password <input type="password" name="password"></label><button>Enter staging</button></form>');
  });
};
