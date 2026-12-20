// SMTP settings and the log of sent mail. Hidden, so administrators only.
module.exports = function(basePath, app) {

    const handle = fn => async (req, res) => {
        try { res.json(await fn(req) || { ok: true }); }
        catch (e) { res.status(e.status || 400).json({ error: e.message }); }
    };

    app.get(basePath + '/config', handle(() => ({
        ...Mailer.settings.get(), passwordStorageProblem: Secrets.problem(), log: Mailer.history()
    })));
    app.put(basePath + '/config', handle(req => Mailer.settings.save(req.body || {})));
    app.post(basePath + '/test', handle(req => Mailer.send({
        to: req.body?.to, subject: 'HyperApps test email',
        text: `This test was sent by ${req.user.username}. Email notifications are working.`
    })));
};
