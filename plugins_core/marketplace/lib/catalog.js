// What is said about a plugin to other installations
const { folderPath, readConfig, files, fingerprint } = PluginPackages;

// null when it is too large to be downloaded
function describe(folder) {
    const hash = fingerprint(folder);
    if (!hash) return null;
    const dir = folderPath(folder);
    const config = readConfig(dir);
    const list = files(dir);
    return {
        folder,
        name: config.name || folder,
        description: config.description || '',
        icon: config.icon || '📦',
        version: config.version || '',
        creator: config.createdBy || config.author || '',
        service: list.some(f => f.path === 'service.js'),
        size: list.reduce((n, f) => n + f.size, 0),
        hash
    };
}

module.exports = { describe };
