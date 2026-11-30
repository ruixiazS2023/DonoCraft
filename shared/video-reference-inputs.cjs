const videoReferencesFor = input => [...(input?.videoReference ? [input.videoReference] : []), ...(input?.additionalVideoReferences || [])];
const audioReferencesFor = input => [...(input?.audioReference ? [input.audioReference] : []), ...(input?.additionalAudioReferences || [])];
function assertUniqueReferences(input) {
  for (const refs of [videoReferencesFor(input), audioReferencesFor(input)]) {
    if (new Set(refs.map(ref => ref.artifactId)).size !== refs.length) throw new Error('同一素材不能重复作为参考');
  }
}
module.exports = { videoReferencesFor, audioReferencesFor, assertUniqueReferences };
