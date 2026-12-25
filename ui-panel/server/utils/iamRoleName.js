const crypto = require('crypto');

const MAX_LENGTH = 64; // IAM 角色名的上限

/**
 * 由集群名拼出的 IAM 角色名。EKS 集群名最长 100 个字符，拼出来超过上限时截断并加上全名的哈希。
 * 没有超过上限的名字不变，已经建好的角色仍能找到。
 */
function iamRoleName(name) {
  if (name.length <= MAX_LENGTH) return name;
  const hash = crypto.createHash('sha256').update(name).digest('hex').slice(0, 8);
  return `${name.slice(0, MAX_LENGTH - hash.length - 1)}-${hash}`;
}

module.exports = { iamRoleName };
