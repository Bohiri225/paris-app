"""Chiffrement compatible avec l'appli (WebCrypto) :
gzip -> AES-256-GCM, clé = PBKDF2-SHA256(mot de passe, sel, 250 000 itérations)."""
import base64, gzip, json, os

from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from cryptography.hazmat.primitives.kdf.pbkdf2 import PBKDF2HMAC

ITER = 250_000


def _cle(mdp, sel):
    return PBKDF2HMAC(algorithm=hashes.SHA256(), length=32, salt=sel, iterations=ITER).derive(mdp.encode('utf-8'))


def chiffrer(texte, mdp):
    sel, iv = os.urandom(16), os.urandom(12)
    ct = AESGCM(_cle(mdp, sel)).encrypt(iv, gzip.compress(texte.encode('utf-8')), None)
    b = lambda x: base64.b64encode(x).decode()
    return json.dumps({'v': 1, 'iter': ITER, 'sel': b(sel), 'iv': b(iv), 'd': b(ct)})


def dechiffrer(enveloppe, mdp):
    e = json.loads(enveloppe)
    d = lambda k: base64.b64decode(e[k])
    return gzip.decompress(AESGCM(_cle(mdp, d('sel'))).decrypt(d('iv'), d('d'), None)).decode('utf-8')
