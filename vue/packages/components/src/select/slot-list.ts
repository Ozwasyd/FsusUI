import { defineComponent, type PropType, type VNode } from 'vue'

export const FsusSelectSlotList = defineComponent({
  name: 'FsusSelectSlotList',
  props: {
    renderSlot: {
      type: Function as PropType<() => VNode[] | undefined>,
      required: true,
    },
    slotGen: {
      type: Number,
      default: 0,
    },
  },
  setup(props) {
    return () => {
      void props.slotGen
      return props.renderSlot() ?? null
    }
  },
})
