const os = require('os');
const { generateQrSvg } = require('./qr');

const VIRTUAL_ADAPTER_REGEX = /(vmware|virtualbox|vbox|vethernet|hyper-v|wsl|docker|loopback|tailscale|zerotier|hamachi|radmin|openvpn|wireguard|tun|tap|bluetooth|pseudo)/i;

/**
 * Score a network interface candidate so real Wi-Fi / Ethernet LAN IPs rank highest.
 * @param {string} ifaceName
 * @param {string} address
 * @returns {number}
 */
function scoreInterface(ifaceName, address) {
  if (!address || address.startsWith('169.254.')) return -100; // link-local APIPA
  let score = 0;

  if (VIRTUAL_ADAPTER_REGEX.test(ifaceName)) {
    score -= 80;
  }
  if (/^(wi-?fi|wlan|ethernet|lan|local area connection)/i.test(ifaceName)) {
    score += 40;
  }

  if (address.startsWith('192.168.')) score += 30;
  else if (address.startsWith('10.')) score += 20;
  else if (/^172\.(1[6-9]|2\d|3[0-1])\./.test(address)) score += 10;

  return score;
}

/**
 * Return all non-internal IPv4 network interfaces sorted by likelihood of being the primary LAN/Wi-Fi IP.
 * @param {Record<string, os.NetworkInterfaceInfo[]>} [interfacesMap]
 * @returns {Array<{ name: string, address: string, score: number }>}
 */
function getLanCandidates(interfacesMap = os.networkInterfaces()) {
  const candidates = [];
  for (const name of Object.keys(interfacesMap || {})) {
    for (const iface of interfacesMap[name] || []) {
      if (iface.family === 'IPv4' && !iface.internal && iface.address) {
        candidates.push({
          name,
          address: iface.address,
          score: scoreInterface(name, iface.address)
        });
      }
    }
  }

  candidates.sort((a, b) => b.score - a.score);
  return candidates;
}

/**
 * Pick the best local LAN IPv4 address, honoring an optional preferred IP if still active.
 * @param {string | null} [preferredIp]
 * @param {Record<string, os.NetworkInterfaceInfo[]>} [interfacesMap]
 * @returns {string}
 */
function getLocalIP(preferredIp = null, interfacesMap = os.networkInterfaces()) {
  const candidates = getLanCandidates(interfacesMap);
  if (preferredIp && candidates.some((c) => c.address === preferredIp)) {
    return preferredIp;
  }
  if (candidates.length > 0) {
    return candidates[0].address;
  }
  return 'localhost';
}

module.exports = {
  getLanCandidates,
  getLocalIP,
  scoreInterface,
  generateQrSvg
};
