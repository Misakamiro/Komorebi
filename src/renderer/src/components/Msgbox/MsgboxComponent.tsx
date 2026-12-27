import { defineComponent, computed, ref, Transition, h, onMounted, onBeforeUnmount, PropType } from 'vue';
import { MsgboxOptions } from './Msgbox';
import Button from '@renderer/components/Button/Button';
import css from './MsgboxComponent.module.less';

const MsgboxComponent = defineComponent({
	name: 'MsgboxComponent',
	props: {
		image: { type: [String, Object] as PropType<MsgboxOptions['image']>, default: undefined },
		title: { type: String, default: undefined },
		content: { type: [String, Object] as PropType<MsgboxOptions['content']>, default: undefined },
		buttons: { type: Array as PropType<MsgboxOptions['buttons']>, default: (): MsgboxOptions['buttons'] => [] },
		onClose: { type: Function as PropType<() => void>, required: true },
	},
	setup(props) {
		const show = ref(false);
		const disable = ref(false);
		const backgroundMouseDown = ref(false);
		const dialogRef = ref<HTMLDialogElement>();
		let showTimer: ReturnType<typeof setTimeout> | null = null;

		const mouseDownTransformStyle = computed(() => (
			backgroundMouseDown.value ? { transform: 'scale(0.97)', transition: 'all var(--ease-elegant) var(--motion-standard)' } : {})
		);

		const handleButtonClick = (button: MsgboxOptions['buttons'][number]) => {
			if (disable.value) return;
			if (button.callback) {
				disable.value = true;
				try {
					const ret = button.callback();
					if (ret === undefined || ret === true) {
						show.value = false;
					} else if (ret instanceof Promise) {
						ret.then((resolved) => {
							if ((resolved as unknown) === false) {
								disable.value = false;
							} else {
								show.value = false;
							}
						}).catch((err) => {
							console.warn('Msgbox button callback rejected:', err);
							disable.value = false;
						});
					} else {
						disable.value = false;
					}
				} catch (err) {
					console.warn('Msgbox button callback threw:', err);
					disable.value = false;
				}
			} else {
				show.value = false;
			}
		};

		const handleKeyDown = (e: KeyboardEvent) => {
			if (disable.value || !show.value) return;
			const buttons = props.buttons || [];
			if (buttons.length === 1 && (e.key === 'Escape' || e.key === 'Enter')) {
				handleButtonClick(buttons[0]);
				e.stopPropagation();
			} else if (e.key === 'Escape') {
				const button = buttons.find((b) => b.role === 'cancel');
				if (button) {
					handleButtonClick(button);
					e.stopPropagation();
				}
			} else if (e.key === 'Enter') {
				const tag = (e.target as HTMLElement | null)?.tagName;
				if (tag === 'TEXTAREA') return;
				const button = buttons.find((b) => b.role === 'confirm');
				if (button) {
					handleButtonClick(button);
					e.stopPropagation();
				}
			}
		};

		onMounted(() => {
			document.addEventListener('keydown', handleKeyDown);
			showTimer = setTimeout(() => {
				show.value = true;
			}, 0);
		});

		onBeforeUnmount(() => {
			if (showTimer) {
				clearTimeout(showTimer);
				showTimer = null;
			}
			document.removeEventListener('keydown', handleKeyDown);
		});

		return () => (
			<dialog class={css.dialog} ref={dialogRef}>
				<Transition
					onAfterLeave={() => {
						document.removeEventListener('keydown', handleKeyDown);
						props.onClose();
					}}
					enterActiveClass={css['bganimate-enter-active']}
					leaveActiveClass={css['bganimate-leave-active']}
				>
					{show.value && (
						<div
							class={css.background}
							onMousedown={() => backgroundMouseDown.value = true}
							onMouseup={() => backgroundMouseDown.value = false}
						/>
					)}
				</Transition>
				<Transition
					enterFromClass={css['boxanimate-enter-from']}
					enterActiveClass={css['boxanimate-enter-active']}
					enterToClass={css['boxanimate-enter-to']}
					leaveFromClass={css['boxanimate-leave-from']}
					leaveActiveClass={css['boxanimate-leave-active']}
					leaveToClass={css['boxanimate-leave-to']}
				>
					{show.value && (
						<div class={css.box} style={mouseDownTransformStyle.value}>
							{props.image && (
								<div class={css.image}>
									{props.image}
								</div>
							)}
							{props.title && (
								<div class={css.title}>{ props.title }</div>
							)}
							{props.content && (
								<div class={css.content}>
									{ typeof props.content === 'string' ? props.content : h(props.content) }
								</div>
							)}
							{props.buttons && (
								<div class={css.buttons}>
									{props.buttons.map((button) => (
										<Button
											type={button.type}
											disabled={disable.value}
											onClick={() => handleButtonClick(button)}
										>
											{ button.text }
										</Button>
									))}
								</div>
							)}
						</div>
					)}
				</Transition>
			</dialog>
		);
	},
});

export default MsgboxComponent;
