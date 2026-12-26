/*
 * Main Server, this is the starting point of full system
 * 
 * @author : Bismay <bismay@smartinfologiks.com>
 * */

require('dotenv').config();

global.moment = require('moment');
global._ = require('lodash');
global.axios = require('axios');
global.fs = require('fs');
global.path = require('path');
global.sha1 = require('sha1');
global.express = require('express');
const multer = require("multer");
const { v4: uuidv4 } = require('uuid');
global.uuidv4 = uuidv4;

const _CONFIG = global._CONFIG = {};

_CONFIG.START_TIME = moment().format();
_CONFIG.ROOT_PATH  = __dirname;
_CONFIG.PLUGIN_PATH = __dirname + "/plugins/";            // installed/local plugins, not in the repo
_CONFIG.PLUGIN_CORE_PATH = __dirname + "/plugins_core/";  // system plugins, versioned with the platform
_CONFIG.OUTPUT_PATH = __dirname + "/output/";
_CONFIG.TEMP_PATH = __dirname + "/temp/";
_CONFIG.CACHE_PATH = __dirname + "/cache/";

const appServer = express();
const upload = multer({ dest: "temp/uploads/" });
global.uploader = upload;

console.log("\x1b[33m%s\x1b[0m","\nHyperApps Initialization Started\n");

require("./api/commons.js")(appServer);
require("./api/guard.js");

const SERVER = require("./api/server.js")(appServer);

// Auth/users must be loaded before baseapp and routes so middleware is globally available
require("./api/users.js")(appServer);

require("./api/secrets.js");
require("./api/mailer.js");
require("./api/activity.js");
require("./api/aicore.js");
require("./api/cache.js");
require("./api/jobs.js");
require("./api/pluginPackages.js");
require("./api/addons.js")(appServer);
require("./api/pluginAccess.js")(appServer);

const BASEAPP = require("./api/baseapp.js")(appServer);

require("./api/routes.js")(appServer);

if(process.env.DEBUG===true || process.env.DEBUG==="true") {
    appServer.use((req,res,next)=>{
        console.log("REQUEST FOR : ", req.url, req.originalUrl, req.path, req.baseUrl, req.method, req.host, req.params, req.body);
        next();
    });
}

appServer.listen(process.env.PORT, error => {
    if(error) {
        console.error("HyperApps could not start :", error.message);
        process.exit(1);
    }
    Guard.started();

    // Optional: fallback route
    appServer.get(/.*/, (req, res, next) => {
        if(process.env.DEBUG===true || process.env.DEBUG==="true") {
            console.log("FALLBACK FOR : ", req.url);
        }

        //res.status(404).send("404 Not Found - The requested resource could not be found.");
        res.status(404).sendFile(path.join(__dirname, "public/error.html"));

        // next();
    });

    console.log("\x1b[33m%s\x1b[0m",`\nHperApps Server Started @ `+moment().format()+` and can be accessed on ${process.env.PORT}/`);
});